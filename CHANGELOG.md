# Changelog

All notable changes to MeshMonitor will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added
- MeshCore: **Log in without a password** for nodes that list your radio as an admin. Time Sync, Neighbours and telemetry subscriptions can use it too. Adds migration 270 (#6939).
- Meshtastic: node details show the node's **MAC address** with a copy button. MeshMonitor now also stores it for nodes heard over a direct connection, not only MQTT (#6942).
- Meshtastic: a node that never reported its firmware version now shows **2.8+** or **Pre-2.8 identity**, worked out from its node number, public key and packet signatures. Adds a **Firmware 2.8+** node filter and upgrade-progress counts in the Firmware Status report. Adds migration 272 (#6950).
- MeshCore Analyzer Observer: **25 more regional analyzers** to pick from under **More brokers**, and admins can **save a broker** to reuse it on every MeshCore source. Adds migration 274 (#6995).
- MeshCore: when several repeaters share a route hash, MeshMonitor now picks the ones that fit the **whole route** best, from neighbour lists, traces and learned links. The route popup shows how sure it is and lists the others. `{ROUTE_NAMES}` uses it too. (#6991)
- Meshtastic: **Transmit Power** shows the region's limit and does not accept a higher value. A stored value above it shows what the radio really uses. A licensed node can go up to 36 dBm (#6961).
- MeshCore: the device configuration page has a **Security** section like the Meshtastic one, with the public key and the private key backup and restore (#6964).
- MeshCore: a channel removed from the companion **stays in the channel list, read-only**, until you clear its messages. Adds migration 276 (#7004).
- MeshCore: each reaction chip now shows **who sent it**, one chip per sender, like Meshtastic (#7005).
- MQTT: the node's MQTT settings open with a **short guide**, and the docs explain which setup you need and what to set each option to. A node that logs into a broker by itself needs no MeshMonitor broker or bridge (#7002).
- Packet Monitor and Unified Packet Monitor: **resize, reorder and hide columns**. The browser keeps the layout. Default widths are tighter, so Content gets more room (#7008).
- MeshCore: show under each message you send **how many CoreScope observers received it**, and in which regions. Set the CoreScope URL per source; empty is off. Sends nothing on the mesh. Adds migration 277 (#7015).
- **Schedule time zone** in the global settings: pick the zone for cron schedules (Auto Announce, Timer Triggers, and Automation Engine schedules with no zone of their own) and for `{DATE}` and `{TIME}` in messages. Blank keeps the server's zone. Every cron field now says which zone it runs in, and the Workspace Auto Announce page shows its next run in that zone (#7019).

### Fixed
- Helm: with `env.baseUrl` set, the **liveness and readiness probes** now use that path, so the pod becomes ready. They got a 404 before, and Kubernetes restarted the pod again and again (#7037).
- Meshtastic: a Channel Database channel that only **repeats a radio channel** is no longer listed, or counted as unread, a second time in that source's channel list. One that holds a message you can't read on the radio channel stays, marked **(Virtual)** (#7025).
- Unified Messages: **heard by** counts each source once. A message the server decrypted could list the same source twice (#7025).
- Meshtastic: the LoRa Radio Configuration summary now names **every region**, for example EU_N_868, not **Unknown (32)** (#7031).
- Meshtastic: an unnamed primary channel now shows its source's **modem preset name** (for example NarrowFast) everywhere, not **Primary** in some views. The v1 channels API returns the same `displayName` (#7024).
- Meshtastic: after channels are reordered, in MeshMonitor or in the Android app through a Virtual Node, **automations follow their channel** to its new slot, on that source only. Importing a channel URL no longer moves history twice (#7026).
- Packet Monitor: scrolling sideways shows the rest of the columns instead of **blank space**, and the header stays in view when you scroll down (#7008).
- OIDC: signing in no longer fails at random with **Invalid session state**. Static files no longer set a session cookie, and the login state has its own cookie (#7010).
- MeshCore: message history now **follows the channel, not its slot number**. A new channel in a reused slot no longer shows the old channel's messages, and a channel added back finds its own again (#7003).
- Meshtastic Virtual Node: the Android app now shows the **signed node** lock for a node whose signature was first verified after MeshMonitor's last full sync with the radio (#6992).
- MeshCore: a direct message sent over a direct route now credits the repeaters that relayed it in the heard-by bubble (#6962).
- Copy buttons work on a plain HTTP address, and say whether the copy worked (#6963).
- Meshtastic: joining an **AEAD channel** offered by a MeshBeacon now turns authenticated encryption on, so the node can read the channel. The offer and the join dialog say so. The MeshBeacon settings can mark the offered channel as AEAD, and a save no longer clears that mark. Adds migration 275 (#6945).

## [4.18.4] - 2026-12-25

The Christmas Edition. Adds quick messages, a Paths view in the Traceroute Explorer, and missed-message replay for the MeshCore Virtual Node. Caps subscriptions on the embedded MQTT broker (GHSA-7rcr-g932-x8pv). See the [v4.18.4 release notes](https://github.com/Yeraze/meshmonitor/releases/tag/v4.18.4) and the [release post](https://meshmonitor.org/blog/2026-12-25-v4.18.4-release) for the full list.

### Upgrade notes
- **One migration (269).** It rebuilds `user_map_preferences` on SQLite databases that still have the legacy `userId` column. Every other database is left alone.
- **MeshBeacon:** the message limit is 60 bytes on every firmware version.
- **Meshtastic Virtual Node:** each client IP's first connection after the upgrade gets the last 24 hours of messages.
- **Copy NodeInfo with push** queues the NodeInfo request on the 30-second NodeInfo chain instead of sending it at once. The response from `POST /api/nodes/:nodeNum/copy-nodeinfo` and `POST /api/v1/nodes/:nodeNum/copy-nodeinfo` adds `pushQueued` and, when scheduling fails, `pushError`. `pushedToDevice` is kept but is always `false`, so scripts that checked it should check `pushQueued`.
- **Remote Admin Scanner:** the expiry is read per source. A source with no expiry of its own uses the 168-hour default instead of the global value.
- **Key repair** sends NodeInfo exchanges only for nodes on its own source.
- **Delete by Distance:** a reconnect no longer runs an overdue check early; the wait already under way continues. A restart still catches up, 2 minutes later.
- **Channel Database messages:** a non-admin can delete them with `channel_database:write`, `messages:write` on the source, and read access to the entry.

## [4.18.3] - 2026-12-18

Adds the opt-in Workspace layout, lookup-only MQTT bridges, longer telemetry retention, and MeshCore passive path learning. Removes MeshCore Auto-Pathfinding and switches Auto Traceroute off on upgrade. See the [v4.18.3 release notes](https://github.com/Yeraze/meshmonitor/releases/tag/v4.18.3) and the [release post](https://meshmonitor.org/blog/2026-12-18-v4.18.3-release) for the full list.

## [4.18.2] - 2026-12-04

See the [v4.18.2 release notes](https://github.com/Yeraze/meshmonitor/releases/tag/v4.18.2) for the full list of changes since 4.18.1.

## [4.18.1] - 2026-11-30

See the [v4.18.1 release notes](https://github.com/Yeraze/meshmonitor/releases/tag/v4.18.1) for the full list of changes since 4.18.0.

## [4.18.0] - 2026-11-17

This release adds support for the Meshtastic `is_automation` bit. MeshMonitor's automation sends now set bit 2 of `Data.bitfield`; messages that carry it show a bot icon, Packet Monitor shows the flag, and Auto-Ack, Auto-Responder and new Automation Engine rules ignore bots unless you tell them not to. It also adds public-instance mode, which trims what signed-out viewers see; an embedded MeshCore MQTT broker; Meshtastic sends over MQTT with no radio; mesh-wide notification defaults; Direct RF Contacts history; verified remote config saves; a security digest preview; and owner and email claims in the Analyzer Observer token. Fixes cover MeshCore telemetry, maps and repeater names, the Virtual Node, the MT↔MC bridge, MQTT config saves and server-side PKI DM decryption. It covers everything since 4.17.3. Upgrading runs migrations 233 to 239 automatically. Read **Upgrade notes** at the end of this section first.

### Added
- **Meshtastic `is_automation` bit.** Every automation send sets bit 2 (`0x04`) of `Data.bitfield`; manual sends are unchanged. Messages with the bit show a bot icon in channels, DMs and Unified Messages, and Packet Monitor has an `is_automation` column. The Automation Engine message trigger gains a **Sent by** filter (any, people only, automations only) and a `trigger.isAutomation` token; new rules start at people only. Auto-Ack and Auto-Responder skip automated messages unless you tick their new **Respond to automated messages** box. Live messages carry the flag, so the icon shows at once. (#6449, #6450, #6455)
- **Public-instance mode**, off by default. When an admin turns it on, signed-out viewers and embeds see positions snapped to a ~1.5 km grid, rounded distance, bearing and altitude, and no raw payloads. Four toggles, each on by default, also hide long names, hide public keys, round times down to the hour and hide message text. CSV and NDJSON exports are blocked for signed-out viewers. A test calls every route signed out and fails on any leak. Embed maps spread nodes that share a cell. Signed-in users and the v1 API see full data. (#5156, #6433, #6434, #6435, #6445)
- **Hide nodes that declined MQTT** from signed-out viewers, a per-source setting, off by default. A node whose last MQTT packet set `ok_to_mqtt` to false, and that this source never heard directly over RF, is hidden with all its data. (#5156, #6393)
- **Embedded MeshCore MQTT broker**, a new source type that MeshCore observers publish to directly. Logins need a signed token or a static password, and every login is bound to an allowlist of observer keys. Caps limit observers, message rate and payload size; the Overview tab shows each connection and the last refused logins. Opt-in upstream forwarding sends allowlisted observers on as-is or under MeshMonitor's own observer key. The default port is 1884. (#6197, #6400)
- **Send Meshtastic messages over MQTT with no radio**, off by default per source. Each source gets its own generated node and can send channel text on Channel Database channels, PKI DMs to nodes with a trusted key, and a NodeInfo every 3 hours. Sends cap at 6 a minute and 60 an hour per source, use hop limit 3, and never come from automations. The toggle warns about downlink airtime. It needs `SESSION_SECRET`. (#4305, #6395)
- **Mesh-wide notification defaults** with per-source overrides. Apprise and desktop alerts hold an event for 5 seconds and send once, naming every source that saw it. Inactive and low-battery alerts dedup by node across sources, and a browser keeps one Web Push subscription, filtered per source. (#5729, #6394)
- **Direct RF Contacts** for Meshtastic and MeshCore: a daily history of the nodes each source hears directly over RF. It adds a report on the Analysis tab with CSV export, a Direct RF section on node detail, and a Network survey "Heard directly" table that no longer empties when the packet log rolls over. History keeps 30 days by default (1 to 365) and starts at upgrade. (#6210, #6388)
- **Verified remote config saves.** A **Verify config saves** box on the Admin Commands tab runs each remote save as a job: send, wait 90 seconds, read the section back, and resend only when a changed field still holds its old value. A missed reply never triggers a resend. A **Verified saves** panel lists jobs and can cancel them. (#4487, #6417)
- **Security digest Preview.** A Preview button beside Send now shows the digest's title and body with a character count, and warns over Discord's 2,000-character limit. It sends nothing. (#6453, #6456)
- **Owner and email claims in the Analyzer Observer token**, so LetsMesh and MeshMapper can link an observer to an account. Set them per source or per broker; only token-mode brokers carry them. (#6454, #6458)
- **Room Sync re-joins rooms without a saved password.** A room this radio logged in to before gets a blank-password login, which a room server's ACL accepts, after each connect and on its normal interval. A refusal turns auto-sync off for that room. (#6408, #6415)
- **Per-trigger enable and disable** for the Meshtastic Auto-Responder, as on MeshCore. (#6405, #6413)
- **MeshCore Auto-Responder scripts get `HOPS`, `ROUTE`, `ROUTE_NAMES`, `HASH_SIZE` and `SCOPE`.** (#6402, #6412)
- **Gateway names** in the "Colour nodes by gateway" legend and in popup gateway chips, in place of hex ids. (#6386, #6387)
- **LoRa transparent mode warning.** A banner and a read-only box on the LoRa config page show when a node runs in transparent mode. The Info tab shows the nRF52 bootloader version. (#6181, #6321, #6392)
- **Room login hint** for the stock MeshCore guest password `hello`, with a button that fills it in. (#6407, #6414)

### Changed
- **MeshCore Companion heartbeat is on by default, every 60 seconds.** The probe is a local request that sends nothing over the radio. Three failed probes start a reconnect, so a hung companion is caught in about 3 minutes. (#6437, #6446)
- **Position requests carry an empty Position.** Exchange Position no longer sends your node's own position, so relays that drop duplicate positions no longer drop the request. The far node still learns your position from your normal broadcasts. (#6047, #6391)
- **Virtual Node apps can send waypoints.** Only admin packets stay blocked when admin commands are off. (#6442)
- **Settings checkboxes sit inline** with their labels. (#6444)
- **Port numbers use the shared `PortNum` constants**, and lint rejects bare ones. (#6440)
- **Docs:** CardMesh links follow its GitHub rename, contributed by @maxhayim. (#6419)
- **Dependency updates**, including rotating-file-stream 4, web-push 4, maplibre-gl 6.18 and satellite.js 7.2. (#6420 to #6430)
- **Translations** refreshed from Hosted Weblate. (#6340, #6432)

### Fixed
- **Server-side PKI DM decryption** built its nonce in the wrong byte order, so it could never open a real firmware DM. It now matches firmware. (#6395)
- **MQTT config saves report a refusal.** When the node refuses the save, for example on firmware built without MQTT, the save returns an error and the cached config stays as it was. MQTT checkboxes no longer stay ticked after a reload when the node reports them off. (#6439, #6448)
- **MeshCore remote telemetry keeps every sensor.** A local Cayenne-LPP decoder reads the records after an altitude reading, such as INA3221 voltage, current and power. (#6389, #6390)
- **MeshCore repeater sources over serial show their name** instead of `Unknown Repeater`. Contributed by @vitska, in their first MeshMonitor PR. (#6431)
- **MeshCore maps draw one neighbour line per pair**, and the tooltip shows both directions with their age. Before, the shown SNR flipped between stale and current values. (#6403, #6404)
- **Automation:** `source-connected` and `source-disconnected` fire for MeshCore sources, once per change (#6437, #6446); MeshCore telemetry triggers carry the node name, key and role (#6397, #6398); the MT↔MC bridge relays the operator's own MeshCore channel posts (#6409, #6410); the Remote Telemetry and Time Sync automation sections save again (#6399, #6411).
- **Virtual Node:** a text message from one app reaches the other connected apps (#6436, #6438); NodeInfo carries the radio's lock and LoRa-heard flags, so Android 2.8 shows the right lock and no "unheard" badge (#5921, #6416); MeshMonitor's own MeshCore channel sends show 0 hops, not "63 hops, 4-byte" (#6441, #6443).
- **Neighbour info scopes by source** before it picks the latest row per pair, so a source no longer loses links another source holds. (#6396)

### Upgrade notes
- **Migrations 233 to 239** run on start on SQLite, PostgreSQL and MySQL.
- **Auto-Ack and Auto-Responder skip automated messages by default.** A message flagged `is_automation` gets no reply unless you tick **Respond to automated messages**. A MeshMonitor bot that answered another bot will stop.
- **Automation sends set the `is_automation` bit.** There is no setting to turn it off.
- **New Automation Engine message rules** default to **People only**. Existing rules are unchanged.
- **MeshCore Companion heartbeat:** existing Companion sources with no stored heartbeat get 60 seconds. That includes sources where you turned it off under the old form, which stored nothing for off. Set it to 0 to turn it off again.
- **Notifications:** push subscriptions collapse to one per browser. Per-source settings keep working until you edit them. Push rows with no user, and the anonymous account, get every source the anonymous account can read. Apprise and desktop alerts arrive up to 5 seconds later.
- **Public-instance mode, hide-declined-MQTT nodes, MQTT sends with no radio and broker forwarding are all off by default.** With public-instance mode on, the CoT/TAK feed is not trimmed; Settings warns about it.
- **The MeshCore MQTT broker** listens on 1884 by default. Docker and Helm do not expose it; map the port yourself.
- **MQTT config saves** wait up to 5 seconds for a refusal. A refused MQTT restore now fails instead of passing.
- **Exchange Position** no longer sends your position to the far node.
- **Room Sync:** rooms with auto-sync on that this radio logged in to before get one blank-password login after each connect, at most one per source per minute, skipped when a login ran in the last hour.

## [4.17.3] - 2026-11-13

This release brings MeshCore close to Meshtastic across most of the app, using one shared implementation for both protocols where they overlap. It also closes a MeshCore channel-secret leak in the v1 API, fixes a cross-source backup read, and adds an opt-in node-name anti-spam filter. It covers everything since 4.17.2. Upgrading runs migrations 223 to 232 automatically. Read **Upgrade notes** at the end of this section first.

### Added
- **Node-name anti-spam**, off by default. An admin turns it on in Global Settings, Security. MeshMonitor then replaces invite links in node names (`t.me`, `discord.gg`, `wa.me` and similar) with `[spammer]` before it stores the name, on every source and protocol. You can add hosts or patterns and re-scan stored names. It sends nothing on air. (#6382, #6383)
- **Fixed Y-axis range on dashboard telemetry charts.** A ruler button in the widget header sets a minimum, a maximum or both; a blank field stays automatic. The range saves per source. (#6348, #6349)
- **MeshCore parity with Meshtastic**, on one shared implementation: map layers, trace on map, Map Analysis and estimated positions (#6260); Packet Monitor and contact graph (#6262); node and DM list sort, filters, grouping and export (#6259); room unread, DM and room mute, mark-all-read and translation (#6261); Settings, telemetry, purge and dimming (#6258); the v1 API, Prometheus, dashboard widgets, Mesh Issues and embed maps (#6263).
- **MeshCore Security tab** with dead contacts, path-hash collisions, advert signature checks, own-key change, packet-rate and clock-offset checks, a scanner, a daily digest, export and a draft notification DM. (#6254, #6281)
- **Per-source device backups for Meshtastic and MeshCore Companion**, each with its own schedule. (#6285)
- **MeshCore notifications:** message, server-event and trace alerts with shared audio settings and click-through (#6253); a Notifications tab for MeshCore MQTT region feeds with broker-link alerts, also for Meshtastic MQTT bridges (#6307); new-node alerts for Repeater sources, behind a 48 hour learning window and a cap of 10 an hour per source (#6306); a clock-out-of-sync alert from passive advert sampling (#6273); a confirmed new-neighbour automation alert (#6274).
- **Mesh Issues node-health rules** for stale nodes, no position, low battery and bad position, on both protocols. (#6279)
- **MeshCore traces in the Traceroute Explorer**, with a log of each trace attempt. (#6276)
- **MeshCore Repeater and Room Server settings.** A structured settings form for a Repeater source, with power-off and private-key restore (#6255), and the same form for remote Repeaters and Room Servers, with settings export and import (#6256). Companion gains a BLE PIN, multi-ACKs, factory reset and channel share and import (#6257).
- **MeshCore automation sections:** Auto Welcome, Auto Favorite, Auto Delete by Distance, Time Sync and Remote Telemetry, plus an inline Script Management panel in the Auto Responder. (#6224, #6223)
- **Multi-channel Timer Triggers** for Meshtastic and MeshCore. A MeshCore timer sends to at most 4 channels, 10 seconds apart. (#6230)
- **Split long messages** in Auto Responder, Timer Triggers, Auto Announce and automations on MeshCore, and through the same splitter on Meshtastic. MeshCore message length caps now match firmware. (#6316, #6330, #6303, #6304)
- **Required repeaters** for MeshCore channel resend. Pick the direct repeaters that must relay your message, with an Any or All match mode. Sent direct messages also show the repeaters heard relaying them. (#6178, #6193, #6194)
- **MeshCore One contact tokens.** Import a `<key:type:name>` token from a message with one click, and share a contact or your own contact from the composer. Nothing sends on air. (#6370, #6375)
- **Virtual channels on a Companion.** A Companion now decrypts channel messages it hears with a Channel Database key and lists the channel with a (Virtual) tag, receive-only. (#6183)
- **MeshWars forwarder**, off by default and admin only. It sends heard-repeater results to the MeshWars territory game as one capped HTTPS POST. (#6005)
- **Stored room posts show read-only** without a live login, and you can change a room's Auto-sync from the login card. (#6332, #6267)
- **Optional `senderName` on MeshCore API channel sends**, limited by a per-source allowlist. (#6282)
- **MeshCore device private key store**, encrypted, with server-side DM decrypt. (#6195)
- **MQTT root topic finder.** A subscribe-only sample of a broker that suggests roots near you, with an offline geocoder for state and city, a MeshCore IATA region finder, and an admin opt-in daily refresh of the community list. The server now rejects an invalid root on save. (#6287, #6335, #6336, #6337, #6338)
- **Fixed position by dropping a pin** on a map, for Meshtastic and MeshCore. (#6174)
- **Colour map nodes by gateway** for MQTT sources. (#6175)
- **Configurable message text length per notification service.** (#6278)
- **`BIND_ADDRESS` environment variable** to choose the address the server binds to, contributed by @williavs. (#6233)
- **Public Key sort** on MeshCore node and DM lists, distinct MeshCore channel markers for private, hashtag and public channels, and a relative-time tooltip on message timestamps. (#6185, #6228, #6214)

### Changed
- **Selecting a MeshCore Room Server no longer logs in.** Saved posts show read-only until you press **Login**. Scheduled auto-sync is unchanged. (#6363)
- **Automatic-trace notifications have their own toggle**, off by default. Traces you start yourself still notify under the traceroute setting. (#6363)
- **MeshCore automated senders have tighter limits.** The Auto Welcome hourly cap holds under concurrent arrivals, a timer sends to at most 4 channels with 10 seconds between them, and duplicate split sequences drop. (#6360, #6363)
- **Security digest.** `POST /api/security/digest/send` needs a `sourceId` and `nodes:read` on that source. Sources that share the global Apprise URL get one combined daily digest. (#6359, #6363)
- **Security reads need `nodes:read` on the source**, on Meshtastic too, for issues, export and key mismatches. (#6285)
- **v1 API MeshCore traceroutes are round trips.** `fromNode*` is your radio, `toNode*` is the target or turnaround hop, and `routeBack` and `snrBack` hold the return leg. (#6311)
- **Notifications honour per-DM mutes** for push and Apprise on Meshtastic. (#6305)
- **Unified Messages remembers the channel you last picked**, per browser, including All Channels. (#5792)
- **The Users tab lists the Remote Administration permission.** It is per source. (#6381)
- **Layout and mobile fixes** across MeshCore in phone landscape, dialogs, section rails, tables, themes and headers; an unconnected MeshCore source shows a "not connected" notice instead of raw errors. (#6216, #6361, #6362, #6366, #6367)
- **Dependency updates**, including i18next 27, `@noble/curves` 2, leaflet.heat 1 and jsdom 31, and refreshed translations.

### Fixed
- **Queued channel sends no longer report a false "ACK timeout".** The local radio ACK now releases a queued channel send (timers, auto-ack, auto-responder, v1 API) at once; before, it waited for the 5 minute sweep. DMs still wait for the target's ACK. (#6373)
- **One failing poll section no longer blanks nodes and channels**, and polling retries slowly while a source is down. (#6358)
- **Restoring a backup:** restore skips backup columns the target table lacks (#6350), the first boot after a restore skips retention purges so an old backup keeps its telemetry (#6354), the MySQL backup list loads again (#6372), and device backups export only the backed-up source's channels (#6284).
- **The dashboard connection banner names the viewed source's host and port**, not a placeholder address. (#6353)
- **`BASE_URL` strips every trailing slash**, not just one. (#6381)
- **MeshCore Repeater sources record hop counts.** A node learned from an advert on a packet-logging repeater now stores how many hops the shortest copy took, and the dashboard map shows it. A node shows unknown until its next advert. (#6220)
- **MeshCore:** channel relay confirmations survive stale updates (#6212); DM and Room history pages per peer, so busy channels no longer hide it (#6186); room posts re-pushed on every sync are deduplicated (#6246); non-hashtag channel names lose the decorative `# ` prefix (#6170); the Packet Monitor origin column never guesses and gates names on `nodes:read` (#6265); MQTT feed channel messages file under their key (#6308).
- **Virtual Node:** the hourly node-DB refresh no longer drops channel names in the Android app (#6161), app DMs no longer stall for 30 seconds (#6163), and replayed messages keep their hop count and MQTT origin (#6189).
- **MQTT bridge uplinks a node's own map report** instead of dropping it on the `ok_to_mqtt` gate, and Reload Config re-reads MQTT map reporting. (#6176, #6177)
- **Automation:** Meshtastic sends cut at 200 bytes so long bodies deliver (#6202), MeshCore remote telemetry reaches `trigger.telemetry` automations (#6237), and the Template Gallery node picker and naming work with several automations (#6271, #6272).
- **Notifications name the node of their own source**, and the key scanner skips MeshCore MQTT sources. Apprise gets up to 30 seconds to send. (#6251, #6252, #6207)
- **Other:** NeighborInfo eligibility honours a direct traceroute (#6151), firmware 2.8 NodeDB replays no longer skew clock offset (#6242), Reticulum prunes interfaces missing from the latest stats (#6121), and chat inputs capitalize sentences (#6217).

### Security
- **The v1 API no longer returns MeshCore channel secrets** to callers without write access to that channel. Admins and users with `channel_<n>:write` on slots 0 to 7 still see `psk`. (#6359)
- **Deleting a source removes its MeshCore device identity key and channel secrets.** (#6359)
- **Dashboard gateway membership needs `packetmonitor:read`** as well as `nodes:read`. (#6359)
- **A user with configuration read access on one source could download another source's device backup**, including channel keys. Creating, downloading or deleting a device backup now needs `configuration:write` on that source; listing stays at `configuration:read`. Backup files are written with mode 0600, and Meshtastic backups no longer store the node's private key. (#6285)
- **Notifications are gated on channel key access**, so a mention cannot leak channel text decrypted with another source's key. (#6253)
- **A Repeater secret no longer appears in the debug log**, and `set prv.key` joins the CLI danger guard. (#6255)
- **Bridge: msgpack 1.2.3** fixes CVE-2026-114613. (#6352, #6355)
- **`npm audit fix`** retires the reachable high-severity advisories in ws, body-parser, socket.io-parser and ip-address. (#6198)

### Upgrade notes
- **Migrations 223 to 232** run on start on SQLite, PostgreSQL and MySQL.
- **MeshCore Room Servers:** selecting a room no longer logs in. Press **Login** to post or fetch new posts.
- **Device backups:** download and create need `configuration:write` on the source (was read). The old global schedule moves to the primary Meshtastic source; other sources start with backups off. Older files go to the only Meshtastic source if there is exactly one, otherwise they are admin-only. Older backup files keep the private key; delete them if that matters to you.
- **Security digests:** digest settings now save per source with a global fallback. An install with a global Apprise URL starts to receive MeshCore security digests, one per day when there are issues. The API digest call needs a `sourceId`.
- **Security permissions:** security issues, export and key-mismatch reads need `nodes:read` on the source.
- **Automatic-trace notifications** default to off.
- **MeshCore timers:** at most 4 channels per timer, 10 seconds apart. Extra channels skip with a log warning.
- **MeshCore DM alerts:** existing MeshCore push subscribers start to receive DM and room-post alerts. Turn off **Direct messages and room posts** on the source's Notifications tab to stop them.
- **Repeater new-node alerts:** a Repeater source whose Newly Found Nodes toggle was saved as on starts alerting after a 48 hour learning period, capped at 10 an hour.
- **Meshtastic DM mute** now also silences push and Apprise alerts for that DM.
- **Automations:** `trigger.telemetry` automations with no source filter also fire on MeshCore readings.
- **MQTT root:** saving a changed root that fails validation returns HTTP 400 (`INVALID_MQTT_ROOT`). Unchanged roots and restores still save.
- **v1 API:** MeshCore traceroute rows are round trips, as described under Changed.

## [4.17.0] - 2026-10-12

The full release of the 4.17.0 line. It ships everything in 4.17.0-rc1 below, plus the work in this section, which went out in rc2 through rc9 and the merges after rc9. Highlights since 4.16.2: inline message translation with a shared cache, cross-source correlation and map links, MeshCore Repeater sources that fill Nodes, Messages and telemetry over serial, MeshCore TRACE SNR history and scheduled traces, the All Channels view, local map markers, Reliable PKI, timed automations, per-source permission checks on every route, and a hardened Docker image. Upgrading from 4.16.2 runs migrations 183 to 202 automatically (183 to 185 are described under rc1). Read **Upgrade notes** at the end of this section before you upgrade a Docker install or one with non-admin users.

### Added
- **Inline message translation**, contributed by @Crim. Translate incoming channel messages and DMs, and your own drafts before you send, through LibreTranslate, an OpenAI-compatible endpoint (Ollama, OpenRouter, OpenAI, vLLM), DeepL or Google Cloud Translation, set under Global Settings. A phrase is sent to the provider once: the result is cached, and every viewer who can read the message, anonymous viewers included, sees the stored translation with no provider call. The cache holds a hash of the text, never the text; an entry unused for 30 days is pruned, and one used by two or more messages is kept. Each provider has its own API key. Migrations 188 and 195. (#5480, #5520, #5527, #5518, #5600, #5519, #5545)
- **Cross-source correlation.** When one of your radios is heard by another of your sources, MeshMonitor says so. The Unified Packet Monitor tags those packets and can filter on them, and the Coverage Report marks fixes sent by your own sources. (#5559, #5560, #5573)
- **Cross-source links on the map**, an opt-in **Show Cross-Source Links** layer on both maps. It draws a directional edge from the source that sent to the source that heard, from hourly counts with SNR and RSSI, and overlays links a traceroute has proven in both directions. A link shows only to a viewer who can read both sources. Links fill from the upgrade on; there is no backfill. Migration 193. (#5561, #5575, #5580, #5586)
- **All Channels view on Unified Messages**, with a channel tag on each message, started by @Cryptoteep. It shows every channel you can read from every source in one feed, holds no DMs, and pages back through the full history. (#5361, #5654, #5736)
- **One row per MeshCore message on Unified Messages.** A MeshCore message heard by several sources is now one row with every source under "Heard by". (#5587, #5590)
- **Message borders show the mesh protocol.** Each message carries a 3px stripe: Meshtastic (MQTT sources included), MeshCore or Reticulum, in the colours of the node popup's protocol badge. On Unified Messages this replaces the per-source border colour and the MeshCore pill. (#5744, #5768)
- **Filtered CSV export of messages**, from an **Export** button on Unified Messages: pick sources, channels, channel or DM, keywords to include or leave out, a date range, a sender and a time zone. An export stops at 100,000 rows and marks the file as truncated. (#5517, #5523)
- **Traceroute Explorer report**, a new card under Analysis & Reports that lists every stored traceroute across the sources you can read, on a linked map and table. (#5511, #5514)
- **Live Mesh Activity dashboard widget.** Every remote node a source heard in the last 1 to 60 minutes (default 10), with packets, SNR and trend, hops and last heard. Migration 190. (#5557, #5570)
- **Sender name opens the node popup** in channel and DM views. The popup now shows the node's status message and last heard, and works from the keyboard. A status that starts with an emoji shows that emoji as a badge on the sender's avatar. (#5645, #5651)
- **Status pill in the header.** It shows the local node's Status Message and sets it from ten presets or free text. The limit is 79 bytes, it needs Device Configuration write on the source, and firmware rebroadcasts a status about every 12 hours. (#5616, #5639)
- **Power and reset actions in Admin Commands:** Shut down, Reboot into DFU mode, and two factory resets named by what survives. Each sends one admin packet and is written to the audit log, as is Reboot now. DFU and both resets work on the connected node only; Shut down also works on a remote node with a typed confirm. (#5614, #5615, #5638)
- **Protection Level picker** for the firmware 2.8 packet signature policy (Compatible, Balanced, Strict), on local and remote nodes. Strict drops every packet that is neither signed nor PKI-encrypted and needs a typed confirm. Saving reboots the node, and each change is audit-logged. (#5612, #5642)
- **TAK team and role settings** (firmware 2.8.0 and later) in the Configuration tab and Admin Commands. A save reboots the node, and device config backup and restore carry the section. (#5613, #5641)
- **Remote admin shortcut.** For admins, the "Remote Admin: Available" badge in a node's details opens Admin Commands with that node selected. (#5535, #5541)
- **Reliable PKI**, off by default, with a global default under Global Settings and a per-source override. **As needed** sends a node your node info before an encrypted request when the last one to it failed: at most once an hour per node and 10 an hour per source, with the times stored so a restart does not reset them. **Avoid PKI** sends telemetry, LocalStats and neighbor requests channel-encrypted, so the node does not need your key; anyone on that channel can read them, DMs are untouched, and it has had no live radio check yet. Node Details gains an "Encrypted requests" line. Migration 198. (#5690, #5691, #5702, #5711, #5724)
- **Local map markers.** Planning notes on the map, stored per source and never transmitted. They follow the source's Waypoints permission (read to see, write to edit), and a source holds up to 1,000. Migration 199. (#5686, #5717)
- **Waypoints and local markers from Map Analysis.** Tools gains Add Waypoint and Add Local Marker, with a picker for the source that sends or stores it, plus Edit and Delete in the popups. (#5685, #5732)
- **MQTT broker preset chooser** in the device, remote-admin and MQTT bridge forms: Meshtastic Official, Meshtastic Official (TLS) or Custom. (#5689, #5700)
- **MQTT hop raise: finer control.** A bridge can opt out with **Skip raise on packets from this bridge** (off by default; the clamp still applies), and text messages, DMs included, can now be picked for the raise, with an airtime warning beside the tick. (#5708, #5709, #5718, #5726)
- **"MQTT not linked" badge** on a source card when the node has MQTT client proxy on and no linked broker, with a link to the fix. (#5013, #5663)
- **Mark a node as aircraft or not aircraft by hand** from Node Details, with a Clear override action. "Not aircraft" holds until the node moves more than 1 km; "aircraft" holds until cleared. Needs Nodes write, and each change is audit-logged. Migration 200. (#5715, #5725)
- **Ask a newly flagged aircraft for its position**, per source and off by default. When on, a node first flagged as a likely aircraft gets 3 position requests over 4 minutes, and at most 2 aircraft per source per hour are asked. (#5704, #5727)
- **Message notification format.** Each user can set the title and body of message notifications per source from `{{ token }}` templates. The default is lighter and names the source once: `Channel · Source` over `Sender: text`. Migration 196. (#5593, #5605)
- **One notification when several sources hear the same packet.** Copies inside 60 seconds raise one alert per recipient; Web Push then names every source that heard it, and only sources that recipient can read. (#5729, #5731)
- **MeshCore channel mute**, from the MeshCore channel view. (#5487, #5522)
- **MeshCore Mentions notification.** A channel message or room post that names the source's own node as `@[Name]` can raise a notification. It is off by default, per user and source, and is limited to one alert per sender every 5 minutes. Migration 202. (#5741)
- **Message Forwarding master switch** per source, a **FWD** pill on the source card that shows and flips it, and an automation action to turn forwarding on or off. (#5537, #5572)
- **Timed automations.** The **On a schedule** trigger gains Start, End and Time zone. The rule does not fire outside the window and turns itself off at the end. A new Timed Announcement template covers the common case. (#5515, #5743)
- **Node discovered and Node updated triggers that work on both protocols.** Node discovered now fires, once per node heard live; MeshCore gains Node updated. New tokens: `trigger.packetId`, `trigger.packetHash`, `trigger.publicKey` and `trigger.name`, and on MeshCore node triggers `trigger.roleName`, `trigger.hops`, `trigger.routeHops`, `trigger.lastHeard` and `trigger.ageMinutes`. (#5534, #5540, #5595, #5603, #5675, #5679)
- **Step outputs in automations.** A Run a script step can keep its result for the rest of the run with no variable: later steps read `{{ steps.<name>.output }}` and `{{ steps.<name>.ok }}`. Node-scoped variables now save on MeshCore triggers. (#5636, #5640)
- **Trace MeshCore paths on a schedule**, a new automation action that holds up to 20 paths, each on its own interval. A path runs at most every 10 minutes and a source sends at most 12 scheduled traces an hour; the last-run times are stored, so a restart or a save fires nothing early. (#5723, #5735)
- **MeshCore Trace SNR history.** MeshMonitor stores the per-hop SNR of every TRACE a Companion radio hears, its own and others', and shows each link direction in Node Details as a history card and full-size charts (24h to 90d). Repeater sources feed the same history, but only on a firmware build with packet logging (`MESH_PACKET_LOGGING`), which stock releases leave off. History is kept 90 days and read with the source's Traceroute read permission. Migration 201. (#5722, #5733, #5742, #5766, #5765, #5767)
- **MeshCore Repeater sources fill in.** A repeater attached over USB or serial now lists its neighbours under Nodes, reports the same local health telemetry as a Companion, and on a packet-logging build feeds the Packet Monitor, turns the adverts it hears into Nodes, and decrypts channel messages with keys you already hold. A decrypted message shows only to users who can read a channel with that key. Migration 191. (#5500, #5505, #5533, #5539, #5553, #5551, #5574)
- **MeshCore channels in the Channel Database.** Store MeshCore channel secrets next to Meshtastic keys, so the server can decrypt traffic from Repeater and MQTT-ingest sources with no device holding the key. An **Import from MeshCore device** button copies a device's channels once. New entries start with no user access; grant it under Users. Migration 192. (#5552, #5576)
- **MeshCore Packet Decode shows plaintext** for channel packets (GRP_TXT, GRP_DATA) when the server holds the key and you may read that channel. (#5567, #5568, #5583)
- **Resend a MeshCore channel message** that no repeater echoed. The resend reuses the original timestamp, so a repeater that already relayed it drops the copy. Limits: 3 resends per message, 30 seconds apart, within 1 hour of the send. Migration 187. (#5512, #5525)
- **MeshCore radio contact list** in Device Configuration: shows and sets the radio's auto-add state, lists favourites the radio does not hold, and pushes contacts into free slots without evicting any. (#5502, #5513)
- **MeshCore: split long Auto-Acknowledge replies**, a per-source toggle, off by default. On, a reply over the text limit goes out as up to 3 numbered parts, 10 seconds apart. Off, it is now cut to fit before the send, so the stored text matches what went on air. (#5564, #5584)
- **MeshCore map toggle: Hide nodes without a current position advert**, per browser, off by default, on the MeshCore and Dashboard maps. Migration 194. (#5578, #5585)
- **Smaller MeshCore additions:** a Message count sort and last-message times in the channel list (#5503, #5506); a countdown and "Path updated" or "No response" on Discover Path (#5508, #5509); a favorite star in Contact Details (#5507, #5510); favorite stars on the local node's telemetry graphs (#5549, #5566); and Analyzer Observer presets for meshcore.ca (primary and backup) and RF Lab (#5671, #5672, #5678).
- **Traffic Management: Estimate impact.** A read-only panel replays the local node's packet log against the form's Position Deduplication and Rate Limiting values and shows how many logged packets they would have dropped. It needs packet logging on. (#5670, #5681)
- **Firmware Updates explains hardware it cannot flash** (meshtasticd, nRF52, RP2040, STM32 and models with no mapped build) in place of the update controls. (#5677, #5680)
- **Prometheus: `meshmonitor_node_last_position_timestamp_seconds`**, so a tracker that is heard but has no GPS fix can raise an alert. (#5699)

### Changed
- **Scheduled automations fire at most every 5 minutes.** A faster cron is refused at save, on create, update, import and duplicate; seconds-level crons are refused too. A saved faster rule keeps running but cannot be saved again without slowing down. One exemption: a rule whose only actions are scheduled MeshCore traces may tick each minute, since that action keeps its own limits. (#5743)
- **Meshtastic Auto-Acknowledge waits before it answers a channel message.** It waits a random 5 to 30 seconds, then sends nothing if two other nodes have already replied or sent a tapback. Set the count under **Maximum number of responses** (0 to 10, default 2, 0 = no limit). Direct messages are answered at once, as before. (#5695)
- **An automation send with empty text is skipped** and logged as "nothing sent", for messages, tapbacks and notifications. The builder now offers **Use suggested template**, warns on a step that will send nothing, and asks "Save anyway?". A script step that cannot store its result now fails the step. (#5636, #5640, #5697, #5716)
- **One name and one icon for the two per-source pages on every source type:** **Device Configuration** (satellite) for what is written to the radio, **Settings** (gear) for what MeshMonitor does for that source, and **Global Settings** for the whole install. Controls moved to match: Meshtastic firmware update is under Device Configuration and PKI DM decryption under Settings; MeshCore default path hash size, default region, the radio contact list and Advert / Discover are under Device Configuration; the MQTT bridge setup is the first section of that source's Settings. A pointer sits where each control used to be. (#5683, #5684, #5694)
- **Number fields can be cleared while you type.** A blank field is outlined and blocks Save; blank no longer means 0. A stored 0 that means "firmware default" says so under the field. (#5649, #5652, #5659)
- **System backups hold every table** and stream the export, so large databases back up again; a backup used to skip most tables and failed outright on a large install. PostgreSQL and MySQL restores now check table and column names against the allowlist. Migration 197. See Security for who can download one. (#5618)
- **MeshCore Trace Path waits as long as the radio says the trace can take**, in place of a flat 45 seconds, so a short or dead path fails in about 10 seconds. (#5588, #5589)
- **Faster first load.** Every route page is now a lazy-loaded chunk: the entry bundle fell from 4.2 MB to about 170 kB. (#5524, #5530, #5526, #5538)

### Fixed
- **Notification settings no longer cross sources.** A source you had never saved notification settings for used the settings saved for another source: its channel ticks (by channel number, which is a different channel on the other source), keyword lists, direct message / emoji / MQTT / new-node / traceroute / server-event toggles, waypoint radius and Apprise URLs. It now uses the built-in defaults, and the Notifications tab says so until you save. **If you run several sources and saved settings on only one, check the others:** Apprise is off there until you add URLs for that source, and channel, new-node and traceroute alerts are off until you turn them on; only direct messages notify. The built-in defaults are quieter too: new-node and traceroute alerts now default to off and the keyword lists start empty (they were `Hi`, `Help` and `Test`, `Copy`, and `Hi` matched inside words like "this"). Web Push for new nodes, traceroutes and server events now reaches only browsers subscribed on the source the event came from (it went to every subscribed browser, twice if subscribed on two sources). No migration; saved settings are untouched. (#5609)
- **Channel and DM mutes work per source again.** Mutes were saved on a shared default row, so once a source had its own notification settings, a mute still showed in the UI but no longer blocked push or Apprise, and a muted channel number was muted on every source. Mutes are now saved and read per source, and a save from the Notifications tab can no longer drop a mute set elsewhere. Migration 186 merges the old mutes into each source's row. (#5487, #5522, #5528)
- **Emoji Reactions off also mutes tapbacks and keycap reactions.** The filter looked only at the message text, so protocol tapbacks and keycap emoji (a digit in a box) still notified. A keycap tapback now also renders as a reaction, not a reply. (#5720, #5721)
- **The Notifications page follows the light theme.** It was painted with fixed dark colours. (#5592, #5604)
- **Windows desktop app: white landing page.** The Windows build shipped without its theme styles. Separately, the landing page and Global Settings could stay light while source pages were dark, because appearance settings saved from a source page were stored per source. Appearance and other UI preferences (units, time and date format, icon and pin style, default landing page, sort order) are now global only; migration 189 removes the per-source copies and keeps a value that every source agreed on. (#5558, #5569, #5599)
- **Vector basemaps crashed the Nodes map with clustering on**, the built-in CARTO vector presets included. (#5516, #5521)
- **A browser with no WebGL2 no longer blanks the whole app** when a vector tileset is selected. It gets the raster form of the map and a note; the saved tileset is not changed. (#5688)
- **Report maps and zoomed-out maps.** The Traceroute Explorer and Coverage Report maps now use your CARTO key; a zoomed-out 2D map shows one world, not repeats with markers on only one copy; and a click on overlapping Coverage Report markers lists them all. Starting a survey for a sender that already has a live one now selects that survey, so Stop is in reach. (#5555, #5556, #5543, #5565, #5544, #5562)
- **LoRa modem presets.** A radio on TINY_FAST or TINY_SLOW loaded as LONG_FAST, and saving any LoRa field then pushed LONG_FAST to it. The preset tables are corrected (LONG_TURBO is CR 4/8), the TINY presets and new regions are listed, firmware 2.8 per-region preset rules are enforced, an unknown preset blocks the save until you pick one, and custom parameters gain a LongModTurbo recipe. (#5546, #5547, #5548, #5571)
- **A config save no longer resets fields it did not show.** A local Security save reset the node's packet signature policy to Compatible; it now reads the node first and keeps it. MQTT saves from Device Configuration and Admin Commands turned off client proxy, map reporting, the map report settings and location consent; they now send them, a remote MQTT save is disabled until that node's MQTT config is loaded, and encryption that is off on the node no longer loads as on. (#5637, #5707, #5713)
- **A broadcast interval of 0 ("firmware default") is saved as 0.** Saving any field in the Position section of a default node set a 32-second position broadcast; a node-info interval of 0 was sent as 3600. The server now refuses a position interval of 1 to 31 seconds and a node-info interval of 1 to 3599. (#5662)
- **A reload after a config save shows what you saved.** NeighborInfo and MQTT saves updated the wrong cache, and device, power, display and bluetooth saves updated none. (#5713, #5714)
- **Status Message save reads the status back from the node.** MeshMonitor used to report "saved" whether or not the node took the write. It now reports the node's own answer: saved, not applied, or no answer. This proves the node's running config holds the value; it cannot prove the node wrote it to flash, so a status can still be lost on reboot. (refs #5745, #5769)
- **Per-section Load in Admin Commands** for Status Message, Traffic Management and MeshBeacon fetched the config and dropped it, so a Save from there wrote defaults over the node. Owner and Channels Load now send one request per click. (#5644, #5659)
- **Traceroutes read the same way everywhere.** Stored rows hold the requester in either column depending on how the run started, and most views assumed one order, which drew links that do not exist and put SNR on the wrong hop. Every view, the v1 API and public embeds now get requester-first rows, and the notification title reads asker to answerer. MQTT sources no longer store an in-flight request as a completed run. Every completed run now stores its position snapshot, so an old run draws where the nodes stood then. (#5611, #5633)
- **Packet Monitor "Hide Own Packets" hid every TX row.** It now hides only your own packets heard back, and a chip shows how many rows the filter hides. (#5579, #5582)
- **Message search.** Date filters matched nothing, a per-source search returned nothing, non-admins could not search Channel Database channels, and MeshCore search read only the last 1,000 messages of connected sources. All four are fixed in the app and the v1 API, and the documented 2-character minimum is now enforced by the server. (#5517, #5523, #5529, #5536)
- **Automations: `trigger.channelName` and the channel-name filter work on MQTT sources** and on channels decrypted with a Channel Database key. An automation that filters on such a channel now fires on MQTT traffic, where before it could not match. (#5738, #5740)
- **A rejected MQTT login is no longer retried for ever.** A MeshCore MQTT ingest source, an MQTT bridge's subscriber and each bridge gateway publisher stop after 5 rejected logins in a row and show "Login rejected"; a changed config or Connect starts them again. Saving a bridge with an unchanged config no longer restarts it. Deleting a source now removes its Observer key rows. (#5596, #5602, #5610)
- **MeshCore delivery marks are honest.** Your own channel message that no repeater was heard relaying reads **Sent to radio**; DMs and room posts read Sent to radio, delivered, or **Not confirmed**, and keep that state across a reload and a restart. MeshCore radios do not report transmissions, so "Sent to radio" means the radio accepted the message, not that anyone heard it. (#5682, #5693, #5730)
- **MeshCore Define Path with 3-byte hashes** always failed with "device rejected" though the device had stored the path, and stored 3-byte paths showed as flood. Repeater and Companion telemetry for the same counters now share one label. (#5554, #5550, #5566)
- **MeshCore Repeater source:** a node opened in Node Details with only its public key, and a node left the map after its next advert. A serial link that drops is now seen and reconnected, and an optional heartbeat probe (on by default for new Repeater sources) reconnects a console that stops answering. (#5632, #5634, #5563, #5581)
- **MeshCore Virtual Node** now relays STATUS and TELEMETRY binary requests, so Home Assistant repeater entities work, and sends the packed path length, so clients read 2- and 3-byte routes correctly. (#5597, #5598, #5608)
- **MeshCore MQTT ingest page** showed a dash for Region and Broker. (#5607)
- **Migrations on a shared MySQL or PostgreSQL server.** An old migration could skip its change because a table or column of the same name existed in another database or schema. Every check now looks at the current one only. (#5531)
- **Phone layouts.** The Reticulum source page showed only its tab bar. The Site Planner now folds after Predict so the ring shows, and clears the old ring when you pick a new origin. Map Analysis tool panels stay clear of the map controls, and its detail pane and time slider fit a phone. (#5648, #5687, #5698, #5706, #5710, #5712)

### Security
- **Permissions are checked on the source a request acts on, on every route.** Many routes checked a per-source permission on any source, so a grant on one source could read, change or transmit on another by naming it. Device configuration, mesh requests, messages, channels, nodes, settings, telemetry, the poll, the v1 API, public embeds and the live WebSocket feed now all check the target source, or the primary source when none is named. Private position overrides are checked per source and withheld from embeds and from v1 tokens without the grant. Admins are unaffected; users with limited grants see less than before, by design. See Upgrade notes for the API changes. (#5655, #5656, #5657, #5658, #5660, #5661, #5664, #5665)
- **MeshCore permission gaps closed.** `/snapshot` returns contacts and nodes only with `nodes:read` and position history only with `nodes:viewOnMap`, and the Channels, Rooms, Node Details, Telemetry and Settings tabs are hidden without their grant. (#5666, #5667, #5668, #5674)
- **Source connection details and credentials.** A source's config now reaches non-admins through an allowlist: a user without `sources:read` no longer sees a node's address or a broker host, broker URLs lose their credentials, and a non-admin with edit rights sees credential fields masked (leaving one alone keeps the stored value). (#5619, #5635)
- **A system backup is a secret, and its download is admin only.** It now holds every table, channel keys in the clear, password hashes and encrypted credentials included. The download was open to any user with `configuration:read`; it now needs an admin. New backup files are readable only by the server's user. (#5618)
- **Docker image hardening.** Every process in the container now runs as the unprivileged `node` user; supervisord and Apprise ran as root before. Development packages no longer ship (the amd64 image fell from 1.44 GB to 964 MB), the base images are bumped (`node:24.21.0-alpine3.24`, and `node:22.23.3-bookworm-slim` on armv7), and `proxy-addr` and npm's bundled `tar` are patched. `RUN_AS_ROOT=true` restores the old process users while you troubleshoot. `cap_drop: [ALL]` now needs `user: "1000:1000"` as well. (#5692, #5701)
- **Restart Container and the install-wide "run now" jobs** (Auto-Enrichment, Position Estimation) are admin only. (#5658, #5664)

### Upgrade notes
- **Migrations 183 to 202** run on first start. Back up first.
- **Docker.** The first start fixes the ownership of `/data` once and records it, so it takes longer on a large volume; `MESHMONITOR_FORCE_CHOWN=true` runs the pass again. USB serial devices mapped as `/dev/ttyUSB*`, `/dev/ttyACM*` or `/dev/ttyAMA*` are granted to `node` automatically; if you start the container with `user:`, add the device's group with `group_add`. A root start with `cap_drop: [ALL]` fails: set `user: "1000:1000"` too. Helm sets `runAsGroup` and `fsGroupChangePolicy: OnRootMismatch`. The LXC template is unchanged. See *Upgrading to 4.17* in the Updating docs.
- **Non-admin users may lose access.** A user needs the grant on the source a request acts on. If someone loses a page after the upgrade, grant the permission on that source under Users. For a public map that draws route lines, grant `traceroute:read` to the anonymous account.
- **API clients.** A request that names an unknown `sourceId` returns 404 (it used to act on the primary source), and one with different `sourceId` values in the query and body returns 400. `GET /api/status` no longer returns install-wide statistics without an admin login. A non-admin WebSocket client must emit `join-source` or `join-all-sources` to receive events. In every traceroute response, v1 included, `fromNodeNum` is now the requester.
- **Notifications.** A source you never saved settings for now notifies for direct messages only, with Apprise off until you add URLs for it. New-node and traceroute alerts default to off. Message notifications use the new lighter format.
- **Automations.** A scheduled rule faster than every 5 minutes keeps running but must be slowed before it can be saved again. A send whose text renders empty is skipped. Auto-Acknowledge on a channel now answers 5 to 30 seconds late, and not at all once two other nodes have answered.
- **Scheduled traces, aircraft position requests and Reliable PKI all transmit, and all are off until you turn them on.**
- **Translation API keys.** The stored key moves to the active provider; enter keys for any other provider again. A custom URL with a sub-path is now used as written.
- **Backups.** Store a system backup like a secret. A non-admin can no longer download one.
- **Appearance.** If two sources held different themes, the global value wins after migration 189; set the theme again under Global Settings if it changed.
- **Config saves.** A position interval of 0 now stays 0. If an earlier save turned yours into 32 seconds, set it back. A local Security save that cannot read the node first returns an error and sends nothing; try again.
- **Number fields.** Blank no longer means 0; type 0 where 0 means "off".
- **Repeater TRACE capture and the repeater Packet Monitor** need a MeshCore firmware build with `MESH_PACKET_LOGGING`. Stock repeater firmware adds nothing there.
- **Desktop app.** The two Virtual Node checkboxes are gone; Virtual Node is set per source under Dashboard, Edit Source.

## [4.17.0-rc1] - 2026-09-30

### Added
- **Ack proof ("Proven receipt")** in Delivery Details. Firmware 2.8.1 reports whether the ack for a DM carries a valid proof from the recipient's key; MeshMonitor shows "Proven receipt" (valid), a warning when a proof fails ("this ack may be forged"), or a muted "Receipt not proven". On multi-hop paths a genuine receipt often reads "not proven", so that is never shown as a failure. Packet Monitor shows the raw value. Display only; migration 184. (#5279, #5489)
- **AEAD channels, Phase 1.** Firmware 2.8.1 adds AES-CCM authenticated encryption for PSK channels. MeshMonitor now stores each channel's `use_aead` flag and sends it back on every channel write (edits, reorder, URLs, import/export, backup/restore, Virtual Node), so a MeshMonitor edit can no longer turn AEAD off. A read-only **AEAD** badge shows on the channel. Decrypting AEAD traffic and an editable setting come in Phase 2, after a 2.8.1 build ships. Migration 185. (#5248, #5492)
- **Broadcast a waypoint from the Automation Engine** (`action.broadcastWaypoint`), with source, key, position, name, icon, expiry, channel, hop limit and "only send when changed". Every waypoint also gets an optional hop limit, set in the waypoint editor with an airtime warning. Migration 183. (#5482, #5484)
- **MeshCore Trace Path: Auto return path**, on by default. The trace now reaches the target and comes back: repeaters and room servers are traced out and back through themselves, and companions turn at the last repeater. It falls back to one-way past the firmware's 63-hop limit. (#5485, #5490)
- **Pin sidebar on MeshCore sources**, sharing one pin setting with Meshtastic. The MeshCore nav now follows the same rules: it starts expanded when pinned and collapses after a nav click when unpinned. (#5481, #5483)
- **MeshCore Repeaters get their own map glyph**, a mesh relay, so they no longer look identical to a Meshtastic ROUTER on the Unified map. Meshtastic ROUTER / ROUTER_LATE / REPEATER keep the tower. Applies to 2D, 3D, legends and the traceroute strip. (#5491, #5501)

### Changed
- **Waypoints and data requests use the node's configured hop limit.** Waypoint sends used a fixed 3 hops; position, NodeInfo and telemetry requests used 3; NeighborInfo requests used 7. All now use the node's own LoRa hop limit, and a per-waypoint hop limit can only shorten it. On a node set above 3, these packets now reach further; NeighborInfo requests stop flooding to 7 hops. (#5484, #5488)
- **Slow API requests get a `504 REQUEST_TIMEOUT` reply** instead of a silently dropped socket. Browsers resend a request whose connection closes with no reply, POSTs included, so a slow request re-ran on every resend (one Trace Path click put a trace on air every 30 s; a slow reboot request could reboot the node again). The handler still finishes in the background, and known-slow routes get a longer timeout. (#5494)
- **Protobufs track Meshtastic's untagged `master`** (`2542e06`), which adds the ack proof, AEAD, slot parity and `SoilWaterMetrics` fields. The loaders now resolve `google/protobuf/descriptor.proto`, which the new field-metadata annotations import. (#5486)

### Fixed
- **Web Push per source.** Subscribing on one source made every source show "Subscribed", and Unsubscribe on any source removed the browser from every source. Status and Unsubscribe are now per source, the browser subscription is only dropped when no source still uses it, and a new "Unsubscribe from all sources" button covers the silence-everything case. (#5493, #5495)
- **MeshCore repeater Configuration** showed TX power 0, position 0,0 and preset "Custom". MeshMonitor now reads `get tx`, `get lat` and `get lon`, and matches presets within 0.001 MHz, since repeaters report frequencies like 869.6179809. (#5496, #5497)
- **Telemetry range selector** vanished when the chosen window had no data, leaving no way to widen it again. (#5498, #5499)

## [4.16.2] - 2026-09-29

The full release of the 4.16.2 line. It ships everything in 4.16.2-rc1 through rc6 below, plus the two fixes in this section. Highlights since 4.16.1: the Coverage Report, likely-aircraft detection with ADS-B flight matching, asset tracking with timeline playback, per-transport breakdowns, sign-flipped position correction, per-source Message Forwarding, MeshCore Ignore/Block, and CARTO vector basemaps. Upgrading from 4.16.1 runs migrations 168–182 automatically.

### Fixed
- **The Nodes list header** grew to ~310px: a global `.sidebar-header` rule laid the title and controls side by side, squeezing every control onto its own line. The header is stacked again (title, filter, one toolbar row), and Filter, Group by Role and Add from URL are now icon buttons with tooltips. (#5477)
- **An aged-out aircraft could never come back on an MQTT source.** The MQTT position path dropped the ignored sender's fix before the age-out lift could run, so the node stayed hidden while still being heard. A live, trustworthy fix now lifts the `aircraft` ignore first; manual and geo ignores are untouched, and replayed or retained frames still never lift. (#5478)

## [4.16.2-rc6] - 2026-09-28

### Added
- **Message Forwarding**, per source, next to the Auto-Responder on both Meshtastic and MeshCore. Each rule copies a matching incoming message (DM or channel, optionally filtered by sender or regex) to one node or another channel on the same source, with an optional `{from}` / `{channel}` prefix. Each rule is hard-capped at 5 forwards per 60 s, at most 20 rules per source, sends never retry, and NodeDB replays are never forwarded. Channel targets show an airtime warning; receive-only and MQTT sources show the rules read-only. (#5446, #5455)
- **MeshCore Ignore and Block**, for nodes and text patterns. MeshCore firmware has no block or mute, so MeshMonitor filters in the client. Ignore stores the message but skips notifications, automations, auto-ack, auto-responder, forwarding and Virtual Node relay, and folds runs into an "N ignored messages" row; Block drops the message on receipt. Text rules match exact, wildcard or regex against the sender name, body or both. Controls sit under the contact detail panel and in two new sections of the MeshCore source's Settings, each with hit counts. Migration 182. (#5408, #5469)
- **`action.setAutomationEnabled`** in the Automation Engine enables, disables or toggles an automation by id (literal or `{{ }}` template), replacing the `runScript` + `curl` + API token workaround. (#5445, #5454)
- **CARTO vector basemaps** (Voyager, Positron, Dark Matter) in 2D, plus a bundled **CARTO Voyager Dark** style: a dark map that keeps land-use colour. A CARTO key, when set, is added to CARTO requests only. 3D and raster-only views use each preset's matching raster tiles. (#5448, #5453)

### Changed
- **The dev tileserver is opt-in**, and `tiles/` is a real directory again. A symlink committed by accident left fresh clones with a dangling `tiles` link and crash-looped the dev tileserver; `lint:ci` now rejects tracked symlinks. (#5470)
- **MQTT docs and help text** say Meshtastic declined meshtastic/firmware#11994 (a per-packet `ok_to_mqtt` override) by design, and name the workarounds. The bridge-side drop from #5418 stays the supported answer. (#5452)
- **Blog:** a One Year of MeshMonitor retrospective. (#5456)
- **Translations updated from Hosted Weblate** (Indonesian). (#5464)
- **Tests:** every react-i18next mock now returns a stable `t`, which ends a class of latent flakes; the EmbedSettings dialog and MeshCore neighbours-config flakes are fixed; the MySQL outlier batch-delete test gets 60 s. (#5461, #5473, #5474)
- 10 Dependabot updates, including `maplibre-gl` 6.11.2, `aedes` 1.2.0 (MQTT broker security fixes), `@tanstack/react-query`, `lucide-react`, `jsdom`, `puppeteer`, `supertest`, the CodeQL actions, and the production and development groups. (#5435–#5444)

### Fixed
- **Packet Monitor** logged firmware 2.8's NodeDB replay burst (~50 packets on every connect) as fresh LoRa receptions after a MeshMonitor restart. Packets with a stale `rx_time` and no RSSI are now skipped. (#5426, #5450)
- **MeshCore Last Heard** took the sender's clock, so nodes with no RTC stayed pinned at a 2024 default. It now uses the companion's own clock (`last_mod`). (#5339, #5451)
- **MeshCore contacts with binary names.** The serial protocol has no checksum, so dropped bytes spliced frames into bogus contacts. Corrupt contact frames are now dropped and binary node names scrubbed. (#5460)
- **MeshCore neighbour polling** hit every source, drawing a 404 from each Meshtastic and MQTT source on every refetch. It now polls MeshCore sources only. (#5472)
- **Module-excluded notices** read as a warning about the section above; they now sit under their own section header. Range Test on 2.8 shows one notice instead of two. (#5447, #5449, #5458)
- **A phantom "Save changes" bar** appeared on the Automation page with no edits, whenever a stored setting was blank. (#5459)
- **Status Message input** cut off its placeholder, and its counter spilled onto the next section's header. (#5457)
- **Mobile:** the Automation, Configuration and global `/settings` pages no longer scroll sideways on a phone, trigger fields stay inside their cards, geofence hints wrap, and the Auto Responder placeholder shows in full on desktop. (#5462, #5463, #5465, #5466, #5471)
- **Geofence Lat/Lng/Radius** fields moved the circle on every keystroke; they now commit on blur. (#5471)
- **Maps embedded in settings pages** painted over the sticky section nav, and Automation number inputs are now bounded, with a server-side interval clamp. (#5467)
- **`/settings`** content scrolled above the section nav; Embed profile modals ignored Escape and had an unlabelled close button; browsers reporting `en-US` hit a 404 before falling back, and `zh-CN` / `zh-TW` now load Chinese instead of English; heap telemetry drew a 401. (#5468)
- **iOS 27 home-screen app** still fogged the Dashboard topbar; it is now pinned like the per-source header. (#5286, #5328)
- **Login username field** no longer auto-capitalises on mobile keyboards, and gives autofill a clearer hint. Thanks @ievans! (#5430)

## [4.16.2-rc5] - 2026-09-28

### Added
- **Asset tracking.** Flag a node as an asset in Node Details → Asset tracking to keep its telemetry for 1–365 days (default 90) on every source, always draw its trail, and exempt it from automated cleanups. The Nodes map draws the asset's whole retained history, thinned to keep its shape, and a playback bar replays the trip with a moving marker at 60×/600×/3600×. Migration 181. (#5354, #5411, #5419, #5422)
- **ADS-B flight matching for likely aircraft**, off by default. When a node becomes a likely aircraft, MeshMonitor asks a community ADS-B feed (adsb.lol or adsb.fi) which flight is there, at most twice per flagging, and shows the match in the popup and details. Migration 180. (#5374, #5410)
- **Sign-flipped position correction**, off by default, per source. A node whose latitude or longitude sign was entered wrong is shown at its mirror point when exactly one mirror lands within range (default 500 km) of the source's own node or a set point, with a notice showing the reported coordinates. Stored data never changes. Distance auto-delete, MQTT geo-ignore, automation geofences, traceroute snapshots and MeshCore contacts all use the corrected point. (#5363, #5409, #5412)
- **Drop automation traffic at the MQTT bridge uplink**, a per-bridge option, off by default. MeshMonitor's own automated sends (auto-ack, responders, announce, timers, geofences, Automation Engine actions, auto-ping and similar) never reach the upstream broker; manual sends still do. A drop counter shows beside the ok_to_mqtt counter. (#5414, #5418)
- **Map clustering toggle** in Settings → Map, separate from the Map Click Zoom Gate. On by default. (#5404, #5407)
- **Helm: expose Virtual Node ports** with `service.extraPorts`, pin a LoadBalancer IP with `service.annotations` (MetalLB, kube-vip, Cilium) or `loadBalancerIP`, and optionally put the Virtual Node on its own `virtualNodeService` so the web UI can stay behind an Ingress. (#5416, #5417)

### Changed
- **MeshCore remote logins wait longer and retry.** Each attempt waits the longer of twice the firmware's estimate or 10 s, and the admin buttons try up to 3 times on silence (never on a refused password). Every login screen shows live progress and a Cancel button. Behind a reverse proxy, a worst-case login can now take about 34 s. (#5400, #5405)
- **MeshCore neighbour lists show the whole table.** The repeater sends at most 10 neighbours per reply, so the Contact Details button and "Poll Neighbours" now fetch up to 5 pages, each spaced by the 60 s radio gap, with live progress and Cancel. The scheduled autopoll stays at 1 page (strongest first) and merges into the stored list instead of shrinking it. (#5413, #5425)
- **OTA firmware updates run on the selected source.** Disconnect, reconnect, verify, retry and cancel act on the source the update was started from, not the primary radio, and use its custom TCP port. (#5424, #5428, #5432)
- **OTA board map** matches the Meshtastic release file names for 2.7.x and 2.8.0: 26 ESP32 boards fixed (including Station G3 and Mini ePaper S3), 13 nRF52 boards no longer offered OTA. Six models shared by several builds are refused with a clear message, and boards with sibling builds (e.g. Heltec V4 / V4 TFT) show a warning before flashing. (#5423, #5429, #5433)

### Fixed
- **Firmware update** failed at Extract on 2.8.0, which keeps each board's binary in a platform folder. (#5402, #5403)
- **Positions** were dated by when a packet arrived, so firmware 2.8 NodeDB replays made stale fixes look newest (and kept stale likely-aircraft badges). They now carry the observation time. (#5401, #5406)
- **Auto-Favorite** stacked one more hourly sweep on every reconnect; packet distribution counts ignored per-channel permissions. (#5427)
- **Nodes list header** controls overflowed a narrow sidebar instead of wrapping. (#5420, #5421)
- **MeshCore channel reorder** could open and immediately close when clicked just as the channel list loaded. (#5431)

## [4.16.2-rc4] - 2026-09-27

### Added
- **Likely-aircraft detection.** A node flying more than a set height above the terrain beneath it (default 500 m; 5000 m above sea level when there is no terrain data) is flagged as a likely aircraft. Mountaintop repeaters stay fixed. Per source, in Settings → Node Display. Migrations 175–178. (#5364, #5365, #5386, #5391, #5396)
  - The map shows a plane badge and popup line, with a Show / Mark / Hide control in both Map Features panels.
  - Auto-Favorite skips likely aircraft by default, and a new automation trigger fires when a node becomes one.
  - Optional age-out ignores (or, opt-in, deletes) aircraft not heard for N hours, and lifts the ignore when a live position arrives. A node that stays put is reclassified as fixed.
  - Flight trails, off by default, draw each aircraft's recent path with a 1 h–7 day lookback.
  - MQTT sources now store position history, so Position History and trails work for nodes heard only over MQTT.
- **First Heard** for Meshtastic and MeshCore nodes, per source: set once from the first believable reception and never overwritten. Shown in node details, map popups and the node export. Migration 179 fills it for existing nodes from the earlier of `createdAt` and Last Heard. (#5390, #5395)
- **Nodes tab quick age filter** (Setting / 24h / 3d / 7d / 30d / All) in the Nodes header. It changes the view only, never the saved setting, and applies to the Nodes list and its map for Meshtastic and MeshCore. (#5387, #5394)
- **MeshCore channel order:** a sort dropdown on the Channels page (device order, name, last message, custom), with drag-and-drop for the custom order. Stored per browser. (#5385, #5392)
- **Reorder MeshCore channel slots on the companion** from Channels settings. Each slot write is read back, a failure restores the original layout, and message history, unread markers, scope, per-channel permissions and MeshCore auto-ack / announce / responder / timer settings follow each channel. Connected Virtual Node apps are disconnected so they re-read the list. Automations that name a raw channel number are listed for review, not rewritten. (#5379, #5397)
- **Unified Messages hop counts:** each source tag shows how many hops that source heard the message at (`?` when unknown). (#5366, #5393)
- **Transmit target window** (Settings → Node Display, default 24 h, 1–720): when the node window is 0 ("all"), auto-traceroute, the remote-admin scanner and remote LocalStats pick targets from nodes heard within this window instead of none. (#5376, #5384)
- **Virtual Node PKI import** opt-in (`allowPkiImport`, off by default) for the MeshCore ImportPrivateKey command, and a Virtual Node card on the MeshCore Node Info view showing its status, admin and PKI settings. (#5350, #5372, #5380, #5381)

### Changed
- **The three node-age controls say what they do:** the sidebar pill is informational, "Node list & map window (hours)" sets the default, and the map's age filter can only narrow it. The Nodes header shows the active window. (#5344, #5373)
- **MQTT and MeshCore sources no longer borrow the primary Meshtastic radio.** Sends, mesh requests, channel pushes, device config, remote admin and connect/disconnect from those sources are refused (`SOURCE_NOT_MESHTASTIC`), and status routes report the source's own state. Send controls on MQTT sources are disabled with an explanation. A disconnected TCP source returns `SOURCE_NOT_CONNECTED`. (#5367, #5371, #5375, #5383)
- **Virtual Node companion commands:** remove, rename, favourite, reset path, import contact and reboot are now handled (admin-gated), along with share/export contact and stats. Private-key import and raw data are refused unless opted in. (#5350, #5372)

### Fixed
- **Security:** an MQTT broker source's Info and Device Config tabs showed, and could write to, the primary TCP node, including its private key. (#5367, #5371)
- **Max node age 0** hid every non-favourite node in the per-source Nodes tab and removed all neighbour links from the map. It now means "all nodes". (#5338, #5352, #5378)
- **MeshCore**
  - A powered-off node's Last Heard kept advancing: contact syncs, path resets and failed DMs stamped it with "now". (#5341, #5343)
  - Nodes with a drifted clock (year 2000 or 2087) broke Last Heard sorting and pinned messages to the wrong place in the channel. Implausible times now fall back to receipt time, and stored bad values heal. (#5339, #5342)
  - New-node notifications never fired for companions in auto-add mode, because the first advert has no name. (#5340, #5370)
- **Local node number** was read from a key the manager never writes, so `/api/config`, spam detection, telemetry security badges and distance auto-delete missed the local node on every source except the default. (#5377, #5382)
- **Mesh Issues C2 "Broadcasting too often"** flagged MeshMonitor's own directly connected nodes because of their phone-only telemetry. (#5388, #5389)
- **MQTT text messages** were stored without hop data. (#5393)
- **Global Settings** lost its Sorting section. (#5368, #5369)
- **`watch-release.sh`** could report a stale run as the release result. (#5362)

## [4.16.2-rc3] - 2026-09-25

### Added
- **Coverage Report** replaces the Range Test module that firmware 2.8 removed, and it's passive: MeshMonitor sends nothing. Every position fix a radio source hears is stored with that radio's SNR, RSSI and hop data, and Reports → Coverage plots the fixes on a map coloured by signal. Drive a GPS node around and read the map.
  - MQTT gateways (opt-in recording) and MeshCore receptions also count as receivers.
  - The report adds coverage gaps, a summary, a grid view, export, deep links and saved surveys.
  - Recordings are kept for 7 days by default (Global Settings → Coverage Report). (#5277, #5334, #5336, #5337, #5348, #5353)
- **Per-transport breakdown (RF / UDP / MQTT)**, with migrations 169–171. (#5101, #5329, #5330, #5332)
  - Network Survey hop buckets, the Packet Distribution cards, Total Nodes and Total Messages split by transport.
  - Total Messages is now a real count, not the last 100 messages.
  - Record Holder and Longest Active route segments keep one record per transport.
  - Counters the firmware reports itself (Radio Statistics, Packets TX/RX and the "(Device)" charts) are labelled as covering all transports.
  - New "Traffic by Transport" charts (nodes heard and packets received, in 5-minute bins) appear on the Info tab and as Dashboard favourites.
- **Purge telemetry outliers.** Use "Clean outliers…" in a telemetry chart's menu, or a source-wide sweep in Settings. It shows a preview, then removes readings more than k × MAD from the series median and/or outside min/max bounds. Admin-only, and each purge is audit-logged. (#5333, #5335)
- **`{{ trigger.packetHash }}`** on MeshCore "A message is received" automations: the 16-character on-wire packet hash, for linking a message to CoreScope maps such as `map.meshcore.com.hr/#/packets/<hash>`. Best-effort for DMs. (#5357, #5359)
- **MeshCore "Add to radio"** adds a node the radio hasn't stored to its contact list, so you can log in to it. If the list is full, favourites are never evicted. (#5349, #5351)
- **User Scripts Gallery:** Discord Webhook DM / PUBLIC. (#5345, #5346)

### Changed
- **MeshCore adverts default to zero-hop, and automated flood adverts are limited to one per hour per source.** That covers the auto-announce burst, timer triggers and the automation advert action, and the limit survives restarts. A manual flood advert asks for confirmation and states its airtime cost. Saved configs with no mode set keep flooding, but fall under the hourly limit. (#5347)
- **Longest Active and Record Holder cards need `traceroute:read`** on the source, and Clear Record needs `traceroute:write`. They used `info` before, which applies across all sources and so could not limit them to one. (#5330)

### Fixed
- **MeshCore**
  - The node list no longer shrinks to just the radio's contacts on every contact update. (#5349, #5351)
  - Logging in to, querying or messaging a node the radio doesn't hold reports `CONTACT_NOT_ON_DEVICE` instead of a generic failure. (#5351)
  - A short key prefix that matches several contacts no longer resolves to the first one, which misnamed repeaters from path hashes. (#5351)
  - Channel messages are matched to their raw frame by decryption, so route, SNR and RSSI no longer attach to the wrong message. (#5359)
- **PostgreSQL restore** advances serial sequences, so inserts after a restore no longer collide or get silently dropped. Migration 174 repairs installs that were already restored. (#5355)
- **Per-transport counts** (#5329, #5332):
  - MQTT-ingested traceroutes were classified as RF.
  - Packets marked only `viaMqtt` were logged as LoRa.
  - A new node's first transport stamp was dropped.
  - Firmware 2.8 NodeDB replays were counted as live receptions.
- **Channels:** deleting a channel now removes its row and messages, and cards shift while you drag to reorder. (#5324, #5326)
- **Position History:** the heading triangle no longer blocks hover and click on the dot beneath it. (#5356, #5358)
- **Dashboard Packet Rate card** is limited to the selected source, and starring a derived chart now keeps its underlying data from being pruned. (#5332)

## [4.16.2-rc2] - 2026-09-23

### Added
- **Add a node from a Meshtastic contact URL.** Paste a `meshtastic.org/v/#...` link into "+ Add from URL" in the node list to add a node this source has never heard, so it can be messaged before any packet arrives. The row carries an "Imported" badge until the node is actually heard. Nothing is sent over the mesh. (#5317, #5318)
- **Scheduled NodeInfo Enrichment.** Settings → Auto-Enrichment runs the Enrichment "Fix All" on an interval or cron schedule. Off by default. Schedules are floored at one hour; the optional push to the device NodeDB sends at most 25 NodeInfo requests per run, 30 s apart, and the timer survives restarts and settings saves without firing early. (#5287, #5322)

### Fixed
- **iOS home-screen app:** the node list fills the phone (#5316), and the status-bar blur gap from #5286 now also applies when the user agent carries no `Version/NN` token. (#5319)
- **LoRa frequency readout for any preset that is not 250 kHz wide.** Firmware ignores `bandwidth`/`spread_factor`/`coding_rate` whenever a modem preset is in use, and never writes the preset's parameters back into them, so those fields sit stale — a bench radio on Long Turbo reported Medium Fast's `250 / 9 / 5`. The frequency was computed from that stale bandwidth, and the channel grid is bandwidth-spaced, so Long Turbo, Short Turbo and Medium Turbo (500 kHz) and Long Slow / Long Moderate (125 kHz) all reported the wrong centre frequency — a US node on Long Turbo channel 14 showed 905.375 MHz while transmitting on 908.750 MHz. The bandwidth now follows `use_preset`, as firmware does; a genuine manual bandwidth is still honoured. Long Fast is 250 kHz, so it was never affected. The panel also reported the stale bandwidth itself, and now reports the effective one. (#5320, #5321)
- **Modem presets 9-16 show their name** instead of `Unknown (9)` in the LoRa Radio Configuration panel, and back up as `LONG_TURBO` rather than a bare number. The display map, the backup enum map and the bandwidth table were three independent literals that had each drifted at `SHORT_TURBO`; they now read one canonical table in `src/utils/loraFrequency.ts`. (#5320, #5321)
- **Restoring a backup naming a preset above `SHORT_TURBO`** (including one exported by the Meshtastic CLI) passed the preset through to the radio as a string instead of its enum number. (#5320, #5321)
- **Medium Turbo link budget** — `rxSensitivityForModemPreset` returned no sensitivity figure for a preset the configuration UI offers. (#5320, #5321)

## [4.16.2-rc1] - 2026-09-21

### Added
- **MeshCore MULTIPART and CONTROL payloads** are decoded rather than shown as unknown types. (#5285, #5308)

### Fixed
- **MQTT-only deployments show their own data** instead of an empty dashboard. (#5283)
- **Large node sets are usable again** — the node list is virtualized and map markers cluster at low zoom, so a mesh fed from MQTT no longer drags scrolling and panning to a crawl. `/api/poll` is also fetched once at mount rather than three times. (#5284)
- **Map Analysis hop shading** counts hops only from traceroutes the local node took part in, so remote nodes no longer render as 0-hop. (#5289)
- **Unified position drift** — a node's position is picked by the freshest observation rather than the newest `lastHeard`, which also reconciles manual position-request responses across sources. (#5292, #5293, #5314)
- **iOS 27 home-screen app:** the header title no longer renders inside the system status-bar blur. (#5286)
- **iOS 27 mobile portrait:** the collapsed node-list arrow no longer overlaps the open Map controls sheet, and a long custom POSIX timezone stays inside its field with the chevron. (#5291)
- **MeshCore source page in landscape** now uses the mobile layout instead of keeping its desktop one, which left the nav row mid-page and the content pane empty. (#5311, #5312)

## [4.16.1] - 2026-09-18

### Added
- **Configuration search** — find a setting without knowing which page holds it, both within a page and across all of them. (#5182, #5226)
- **Waypoint arrival alerts** — notify when a node comes within a configurable radius of a waypoint, with dedupe so one arrival does not fire repeatedly. (#4750, #5228)
- **@ mention autocomplete** in conversations, with the mention rendered as a chip. (#5276, #5280)
- **Firmware from a file or a URL** — flash a `.bin` uploaded from disk (#5249, #5252), and a custom firmware URL is now a real install target rather than a link (#5011, #5257).
- **Script update checks** — the gallery reads each script's version from the author's `mm_meta`, reports which installed scripts have a newer release, and installs one on request. (#5255, #5272, #5274)
- **Per-automation hop-limit override** for automated sends. (#5121, #5259)
- **MQTT hop-limit override split into a raise and a clamp**, so the two intentions no longer share one control. (#5188, #5190, #5256)
- **Beacons list** — a table-backed list behind a button that carries the current count. (#5232, #5235)
- **Auto-traceroute per-filter AND/OR modes and named channels.** (#5230, #5241)
- **Choose what the official map pin's colour means** — node identity or hop count. (#5018, #5258)
- **Mark a node as solar, or not**, overriding the automatic guess. (#3195, #5260)
- **"Mark all read"** beside the Sources unread toggle. (#5197, #5224)
- **Module settings are gated on the device's `excluded_modules` bitmask**, so a firmware build that cannot run a module no longer offers to configure it. (#5065, #5273)
- **Mobile channels layout** — Beacons and the send actions move to their own row, letting the composer collapse to one line. (#5265, #5267)

### Fixed
- **Traceroutes are sent at the node's configured hop limit**, not a fixed 7. (#5262)
- **MeshCore** — DM and channel retries reuse the original `senderTimestamp` with an incrementing attempt, so a retransmit no longer reads as a duplicate message (#5202, #5203); `lastHeard` only moves forward and every receive path stamps it (#5242); `runExclusiveRadioOp` is bounded so a stuck radio op cannot park the chain forever (#5244); in-flight Auto-Pathfinding runs are cancelled on stop or reconnect (#5171); `/dev/serial/by-id` and `by-path` serial paths are accepted (#5172, #5174); the Repeater serial path is checked too, warn-only (#5178, #5179); the admin console reports a clear error when it receives HTML instead of JSON (#5268, #5270); snr columns widened to REAL/DOUBLE (#5175, #5176).
- **The embedded MQTT broker stops without hanging on connected clients.** (#5264, #5266)
- **Shared-key channels no longer swallow history**, and local edits show without a restart. (#5183, #5269)
- **NodeInfo enrichment** — blank values no longer undo enrichment, map labels are no longer stubbed (#5231, #5234), and the count stops oscillating on repeated Fix All (#5193, #5198).
- **MeshMonitor no longer connects to a `MESHTASTIC_NODE_IP` nobody configured.** (#5237, #5239)
- **Enum settings are validated on both load paths, from one list**, so a bad stored value cannot reach the UI through the path that skipped the check. (#5261)
- **`clearPacketLogs` quotes the `sourceId` identifier in its delete.** (#5238)
- **Maps** — centre on the rendered marker and add a Spread Nodes toggle (#5177, #5181); outline the popup badge and pin its actions below the scroll (#5247, #5253).
- **Line breaks are preserved** in the unified messages card and modal. (#5250, #5251)
- **The channel reorder handle can be dragged on touch.** (#5233, #5240)
- **The Add Widget picker on the dashboard scrolls.** (#5191, #5192)
- **DM list falls back to sorting nodes by `lastHeard` descending.** (#5143)
- **Mobile** — Security tables, the Packet Distribution toolbar and telemetry marker density on a phone (#5194, #5195, #5196, #5199), plus two global class collisions that overlapped the issue-card text (#5200).
- **The bundled Apprise API server swallows `BrokenPipeError`** when a client disconnects early, instead of printing a traceback for a notification it already dispatched. (#5184, #5185)

### Security
- **Cross-source message leak on three endpoints** — `GET /api/messages`, `GET /api/messages/channel/:channel` (#5227) and `GET /api/messages/unread-counts` (#5225) checked permissions with **no source id at all**, then answered for the caller-supplied `?sourceId=`. A `messages:read` grant on any one source returned another source's messages, bodies included. All three now scope the check to the requested source.

### Changed
- **armv7 JS artifacts build natively rather than under QEMU**, and the armv7 Docker build has enough time to finish. (#5205, #5207)
- **A Retag workflow** moves an alias tag without a rebuild. (#5206)
- 11 Dependabot updates across the production and development groups.

## [4.16.0] - 2026-09-10

### Added
- **Route segments honour the map transport toggles** — Show RF / UDP / MQTT now filter traceroute route segments, not only node markers. Traceroutes recorded before this release carry no transport information and are treated as RF. (#5097)
- **Per-source unread DM badge on the Sources list**, with a per-user switch to turn it off. (#5124)
- **Operator privacy disclosures** — publish a privacy policy, terms of service and contact document from inside MeshMonitor, either hosted or linked. (#5156)
- **Philadelphia MeshCore 500 radio preset.** (#5137)
- **MeshBeacon warns on non-compliant offers** — a received offer whose preset and region combination breaks the regulator's rules is now flagged. (#5103)
- **MeshCore observer device stats** — device statistics and noise-floor telemetry read from the `/status` topic. (#5040)

### Changed
- **MeshCore TCP sources default to port 5000**, where the WiFi and Ethernet companion builds listen. Native-TCP builds still use `4403`; set the port explicitly when adding such a source. (#5160)
- **Traffic Management moved to the firmware 2.8 non-zero-enables schema.** (#5123)
- **Three migrations run on first boot** (160, 161, 162). All are additive and idempotent.

### Fixed
- **Large meshes no longer drop the TCP link mid config sync** (#5122) — a reporter with a ~190 node NodeDB packet-captured the disconnect, and the fix took four passes: scope the connect timeout to its own attempt so it cannot outlive it and kill a healthy socket, name every socket teardown, defer the favorite write-back so it stops injecting an admin packet into the middle of the NodeDB stream, detect a stalled sync instead of hanging with no detection at all, and retry sooner afterwards, ramping 3s to 10s to 30s so recovery takes about 16s rather than about 73s.
- **MeshCore** — decode the RepeaterStats and Core stats fields the pinned library dropped (#5125); guard an unhandled-rejection crash from bare library rejects (#5102); refresh `lastHeard` on a telemetry round trip, not only on adverts (#5131); route MQTT ingest sources through every MeshCore read path and give them their own page (#5094, #5096); theme the MQTT ingest inputs and the channel/room row buttons (#5135, #5071).
- **Maps and UI** — give the Leaflet credit room beside the packet monitor (#5099); stop chart panels overflowing the viewport in portrait (#5093); keep the GPIO Pin Usage sidebar inside the viewport (#5100); scope the non-scrollable-page rule to the channels tab.
- **Configuration and data** — scope traceroute purges, and guard the sibling that never did (#5088); stamp the security load gate from the per-section load too (#5077); request the survey under `/api` so it reaches the API router (#5078).

### Security
- **Device credentials are no longer written to debug logs in the clear** — WiFi PSK, MQTT password, private key and admin key are redacted. `publicKey` still prints in full, by design. (#5141)

## [4.15.2] - 2026-09-01

### Added
- **Mesh Issues Analysis** — a scheduled, passive health scan that turns telemetry, RF adjacency and per-node flags into a triaged list of findings you can act on. It costs the mesh no airtime. Phase 1 laid the foundation and the Tier A rules, Phase 2 added the Tier B RF-graph rules, and Phase 3 added the coverage preface, the dismiss UI, Tier C and the settings. Follow-ups brought the A5 cadence, pagination and an auto-close setting, a map on Router Cluster findings, a reorganised report (dashboard, tables, by-node view, bulk actions) and clickable node references with a source picker. (#4964, #4966, #4967, #4968, #4972, #4975, #4981, #5002)
- **Device Health automation triggers + template** (#4558) — five new Automation Engine triggers built on data MeshMonitor already receives, so node-health alerts no longer need a bespoke feature: **node silent** (not heard for N minutes / heartbeat lost), **node online** (recovery), **node rebooted** (uptime reset), **node power changed** (external power lost/restored), and **battery declining** (a "not charging" trend proxy). Noise floor is now a selectable telemetry field too. A new **Device Health** starter template quick-creates the notifications — pick a source/node, toggle any of ten alerts with thresholds, and it builds one automation per alert (each still fully editable). All alerts are passive (zero mesh airtime) and restart-safe. Caveats surfaced in the UI: noise floor is local-node-only on Meshtastic; power/charging are heuristics (no charge-state field in the protocol); MeshCore reboot/power/trend detection is deferred. (#4873, #4874, #4876, #4877, #4878, #4881)
- **Unified map controls sidebar** — the floating panels on the Dashboard map, the Nodes tab map, Map Analysis and the MeshCore map all moved into one shared sidebar. (#4909, #4914, #4919, #4920, #4921)
- **Packet Monitor gains a full portnum filter and free-text content search**, plus a stop-capturing control on every packet monitor. (#4957, #4958, #4960, #4961)
- **Installed Scripts inventory** in global settings, showing what is installed and what uses it. (#4942, #4956)
- **MeshCore neighbour autopoll** — a per-node retrieval scheduler that keeps neighbour data fresh. (#4618)
- **MeshCore additions** — a per-source Default Path Hash Size setting (#4945, #4951), a telemetry time-window selector in node details (#4970), a separate age timeout for infrastructure nodes (#4899, #4901), and truly-unscoped floods instead of the node default region (#4932, #4937).
- **Map additions** — Zoom to Fit on the Unified and Dashboard maps (#4898, #4902), support for a Carto basemap API key (#4934, #4936), and per-node colours from the Meshtastic app algorithm for pins and node lists (#4880, #4924).
- **"Show all" (0 = never) option for Maximum Age of Active Nodes.** (#4947, #4949)
- **The header connection badge cycles through status, battery and airtime** (#4917, #4927), and Disconnect/Reconnect moved into the System Status popup (#4908, #4912).
- **Restore button on Device Backup Management** — one click, no manual steps. (#4926, #4933)
- **Nightly firmware channel** for develop (2.8.x) builds. (#4950)
- **Reception Heard column shows seconds** — the per-source reception table on the Unified Messages page now displays `HH:MM:SS`, for relay-delay and telemetry-correlation analysis. (#4869)
- **Unread bell in the mobile channel dropdown** — the channel picker's unread count now carries the 🔔 indicator on mobile, matching the desktop channel list. (#4660)
- **Indonesian** joins the language picker. (#5003)
- **Site Planner toolbar controls grouped into labelled dropdown menus.** (#4871, #4886)

### Changed
- **B1 Router Cluster now requires evidence of client overlap.** Two or more router-role nodes that hear each other but each serve a distinct set of local clients no longer flag as a cluster, so a well-sited backbone stops appearing in the report. A configurable distance guard (`routerClusterMaxLinkKm`, default 30 km) stops MQTT gluing routers 100 km apart into one finding. (#4976, #4977, #5000)
- **C1 key-security findings carry structured evidence** — `duplicateKeyDetected` gains a `sharedWithNodes` array of `{nodeNum, name}` refs. The existing `details` string is kept for compatibility, and the UI hides it when both are present.
- **Migration 155 runs on first boot**, clearing stale `keyMismatchDetected` flags whose fingerprint matches the PKI-error path. Genuine current PKI failures re-set the flag on the next failed DM. No user action needed.

### Fixed
- **Key-security reads are scoped by source**, and stale flags are cleared. (#5001)
- **3D node markers keep their role glyph across zoom** — mixing the SDF disc and non-SDF glyph rasters in one MapLibre layer made glyph markers collapse into plain discs at some zoom levels; they now render in two homogeneous layers. (#4863)
- **ESRI satellite basemap** — damped the synthetic water-blue tint via a saturation filter, and fixed the white halo on satellite-map node labels. (#4860)
- **Map Analysis** — better trail rendering and autozoom (#4999), and panning is preserved while measuring distance (#4965, #4998). The workspace is themed with semantic tokens instead of hardcoded dark. (#4911, #4913)
- **`ok_to_mqtt` violations are annotated with broker classification**, removing the false positives on private brokers. (#4982, #4996)
- **MeshCore** — stored neighbour "last heard" ages instead of showing 0s ago (#4978, #4979); the serial fd is released on a failed connect so a USB replug reconnects (#4922, #4923); `set_out_path` is verified by device read-back rather than the tag-less ack (#4631, #4906); `LogRxData` is correlated by identity, not hop count (#4883, #4905).
- **Telemetry purges send `sourceId`**, so MeshCore purges succeed. (#4973)
- **Scripts appear in the settings section nav.** (#4962)
- **Beacon Offers Panel hit the wrong URL and showed nothing.** (#4946, #4952)
- **Site Planner explains why coverage is a circle** — the budget outran the radius, or there is a DEM gap. (#4727, #4940)
- **The MeshMonitor logo and wordmark are hidden on per-source pages.** (#4939)
- **The Carto API key field moved to the Map settings section.** (#4938)
- **The backup restore reboot notice comes from the actual flag.** (#4935)
- **Node text stays legible on per-node coloured rows.** (#4928)
- **A self-targeted `deviceReboot` is treated as a local reboot.** (#4847, #4915)
- **The known mqtt-proxy TLS field-name bug is documented.** (#4994, #4995)

## [4.15.1] - 2026-08-21

### Fixed
- **Site Planner no longer fails with a JSON parse error** — the predictive RF coverage request was sent to `/rf/coverage` instead of `/api/rf/coverage`, so it fell through to the SPA and returned HTML, which the frontend then tried to parse as JSON (`Unexpected token '<'`). The path now includes the `/api` prefix like every other API call, and the regression test was corrected — it had asserted the buggy path. (#4862)

## [4.15.0] - 2026-08-21

### Added
- **Reticulum network support** — MeshMonitor can now bridge to and monitor a [Reticulum](https://reticulum.network/) network end to end: LXMF messaging, node position and telemetry, own-mode radio, and topology / remote monitoring. (Epic #3960, Phases 1–4)
- **RF predictive coverage & Site Planner** — model the expected radio reach of a node or an arbitrary map point using a Fresnel-zone + path-loss model, sweep the parameters, and view the result as a map layer. A dedicated Site Planner panel makes predictive coverage reachable, seeded from the node's live LoRa config. (#4727)
- **Passive network survey** — a reach, neighbours, and hop-distribution survey built entirely from traffic already received, so it costs the mesh no extra airtime. (#4726)
- **Message Delivery Details** — click any message for delivery diagnostics: the exact Meshtastic RoutingError code, a per-message event timeline, and a Heard-By correlation showing which nodes relayed it, plus persisted ACK metadata for confirmed DMs. (Epic #4816; #4851, #4855)
- **3D maps** — optional 3D terrain on the Mesh Map, Unified Map, and classic map; 3D node markers now match the 2D map (color, type glyphs, age dimming) and open node popups on click. (#4704, #4808)
- **GNSS satellite constellation overlay** — a live sky plot and DOP map for a node's GPS/GNSS fix. (#4729)
- **Satellite + labels (hybrid) map tiles** — a new base-tile option. (#4728)
- **Node Status Messages** — receive and display the status text nodes broadcast. (#4818)
- **MeshBeacon** — completed MeshBeacon + XEdDSA support, an actionable invitation card, and configurable broadcast interval and transmit region / broadcast targets. (#4689, #4723, #4802)
- **Prometheus metrics endpoint** — scrape mesh-health metrics for Grafana / alerting. (#4757)
- **Telemetry graph CSV export** — each node telemetry graph and each Dashboard favorite chart gains a download control that exports the currently plotted series (display units, same averaged points shown on the chart) as UTF-8 CSV for Excel/spreadsheets. Optional solar and paxcounter columns are included only when present. (#4771)
- **Automation additions** — a **Run Now** action to fire an automation's actions immediately, a geofence anchored to a waypoint, and the triggering message shown in the run log. (#4827, #4722, #4711)
- **Map & node-list additions** — a non-linear age filter with week/month reach, an Uptime sort in the node list, and a badge for nodes with incomplete NodeInfo. (#4770, #4814, #4720)
- **MeshCore ⭐ favorite syncs to the firmware favourite bit**, bidirectionally. (#4838)
- **Notifications now show the service, channel, and instance.** (#4845)
- **Public-key mismatches are now explained**, not merely asserted, in the security UI. (#4738)
- **Position-precision warning** — warn when a node's position precision exceeds the public-channel clamp. (#4705)
- **More languages** — Polish and Traditional Chinese added to the language selector. (#4748, #4742)

### Changed
- **MapLibre GL upgraded from v5 to v6.** (#4650)
- **Airtime neighbour averaging counts CLIENT_BASE nodes as infrastructure.** (#4822)
- **Traffic Management configuration is gated on firmware 2.8.** (#4792)

### Fixed
- **Relayed packets no longer attribute their RSSI/SNR to the source node** — signal stats from a relayed packet were being credited to the originating node. (#4849)
- **Node metrics refresh from MQTT telemetry.** (#4755)
- **MeshCore fixes** — telemetry honours the configured temperature unit (#3659), Trace Path preserves hop hash width (#4787), and channel 0 is reserved for the implicit Public channel (#4733).
- **Traceroute channel resolution** — fixed three bypassing paths plus PSK/name gaps. (#4712)
- **Firmware region names all resolve, and UNSET is no longer written back to radios.** (#4749)
- **EnvironmentMetrics current is labelled mA, not A.** (#4780)
- **Bearer API tokens are accepted on `requireAdmin` routes.** (#4784)
- **Sign-in stays reachable** when landing on a source without connection permission. (#4829)
- **Invisible links on sent message bubbles fixed.** (#4821)
- **Mobile bottom nav stays tappable under the search modal**, plus three mobile/map CSS quirks. (#4774, #4776)
- **Waypoints persist their virtual flag on edit.** (#4795)
- **Packet log drops exact-duplicate receptions.** (#4811)
- **NodeInfo position/telemetry history is recorded only for the local node.** (#4809)
- **A virtual node no longer advertises a stale local node number after a num change.** (#4779)
- **Automation fixes** — the `deviceReboot` target accepts `!hex` node IDs (#4826), and the MT↔MC bridge relays the operator's own messages and marks tapback/reply text (#4695, #4697).
- **Position-history rendering and fetching are bounded.** (#4743)
- **Asynchronous TCP socket write failures now propagate.** (#4692)
- **Messages that mention `areyoumeshingwith.us` are no longer hidden.** (#4751)
- **Map node popups render one card, not a card inside a card** — Leaflet's popup wrapper and the app's own node card both drew a background, border, radius and shadow, so a popup showed a double border with an uneven inset. The wrapper is now the only shell. Long popups also scroll their body under a pinned header instead of clipping the card, and are capped by the viewport on phones. (#4677)

## [4.14.1-rc3] - 2026-08-10

### Added
- **Movement automation triggers for stationary fleets** — two Automation Engine triggers aimed at tamper / theft watch on fixed GPS nodes. **Became mobile** fires when a hand-selected node's mobility flag flips stationary → mobile (MeshMonitor's >100 m position-history heuristic). **Left home** fires when a watched node moves farther than a configurable threshold (default 300 m) from a per-(automation, node) home anchor; the home is seeded from position-history inliers when available (else the first live fix), gently averaged while the node stays within half the threshold, and persisted (migration 139) so a restart never silently re-homes a moved node. Saved automations gain a **Reset homes from history** action, the node picker lists stationary nodes first, and message/notify templates can use `{{ node.longName }}` / `{{ node.nodeId }}`. (#4648)
- **Set a node's private key from Device Configuration** — the Security section can now write the **local** node's X25519 private key (previously copy-only), for restoring a node's identity from a backup or migrating it onto replacement hardware. On a genuine key change the handler derives the matching public key and sends both, so the node can't be left advertising a key that no longer matches its secret. Local device only — never remote admin — and saving a changed key requires confirming a dialog spelling out the impersonation / duplicate-key risk. (#4632, #4654)

### Fixed
- **Node purge now clears its automation bookkeeping** — purging a node also clears its auto-favorite targets and assignments (#4633), and its auto-traceroute and auto-time-sync allowlist entries (#4630), so a re-added node no longer inherits stale automation state.
- **MeshCore: a lost `out_path` acknowledgement is treated as success, not failure** — route establishment no longer reports a spurious failure when the ack is dropped in flight. (#4625)

## [4.14.1-rc2] - 2026-08-09

### Added
- **Unread divider and jump-to-first-unread** in the message view, for both Meshtastic and MeshCore conversations. (#4607)
- **Position-estimation anchors** — the estimator now records and exposes the traceroute/neighbor observations behind each estimated position, so Node Details can show *why* a position was inferred. (#4609)
- **MeshCore Analyzer Observer: static MQTT username/password auth** — an alternative to the signed Ed25519 token for brokers that don't verify it, stored encrypted per source. (#4595)
- **Theme color scales** — a **sequential** scale for magnitude ramps and a **categorical** scale for chart series, both distinct from the role-color tokens and consistent across every theme. (#4611, #4605)
- **Automations: a distinct reaction emoji for MQTT-sourced pings**, so a ping that arrived over MQTT is visually separable from an RF one. (#4594)

### Changed
- **Theme colors are named by role, not by swatch** — the palette moved to semantic role tokens (read from a script rather than raw palette vars), and the whole stylesheet set — CSS modules, global sheets, `nodes.css`, and inline component styles — was migrated onto those tokens. No behavior change beyond consistent, theme-following colors everywhere; the theme gallery was refreshed to match. (#4579, #4622, #4623)

### Fixed
- **Themes: tinted backgrounds ignored the active theme** and reverted to hardcoded palette swatches; both are fixed and now follow the selected theme. (#4617, #4620)
- **Themes: chart slots now stay visually distinct in every theme** instead of collapsing to similar colors in some. (#4606)
- **ESM: explicit `.js` extensions added to relative specifiers in server-compiled code**, and the build now fails on unresolvable runtime imports so a missing extension can't reach a `dist/`-only deployment again. (#4596, #4598)
- **MQTT: message events and alerts now fire for MQTT-sourced messages** that previously arrived silently. (#4593)
- **MeshtasticManager: stopped auto-acknowledging tapbacks** — a reaction is not a message that needs an ack — and the auto-ack tapback guard now keys on the emoji flag rather than its mere presence. (#4569, #4589)
- **Unified views no longer drop nodes with a non-numeric `nodeNum`.** (#4573)
- **Map: pending-traceroute nodes are no longer shaded as 0-hop/local** while their route is still being resolved. (#4570)
- **UI: surfaces why a Neighbor Info request was rejected** instead of failing opaquely. (#4575)
- **Position estimation: `replaceAnchors` is now atomic**, with its empty-`nodeNums` contract documented. (#4614)
- **Removed a dead `hopsAway` write** in `processNodeInfoMessageProtobuf`. (#4604)
- **Desktop: `dist/components` is now bundled into the packaged app.** (#4592)
- **Analysis: the hop-counts scan is bounded**, and telemetry-request failures are surfaced in the UI. (#4580)

### Docs
- **Link quality: corrected where `hopsAway` comes from.** (#4590)

## [4.14.1-rc1] - 2026-08-05

### Added
- **MeshCore strict receive-only mode** — a per-source switch that stops a MeshCore source transmitting. Messages, adverts, path discovery, remote CLI, logins, telemetry requests and every automation are held; receiving, the packet log, the Analyzer Observer, contact/telemetry updates and local serial configuration keep working. MeshCore firmware has no radio-level transmit switch, so this is enforced in software — link-layer acknowledgements and any advert schedule configured outside MeshMonitor are unaffected, and the UI says so. Defaults to off. (#4550, #4552, #4555, closes #4547)
- **Analyzer Observer reports battery, uptime and noise floor** in its status payload. (#4557, closes #4556)
- **Map Click Zoom Gate setting** — the zoom below which clicking a crowded marker zooms in first is now configurable (default 13, `0` disables) instead of hardcoded at z13. (#4563)

### Changed
- **MeshCore contact positions now require `canViewOnMap`**, not just `nodes:read` — matching how Meshtastic nodes have always behaved, so a read-only user can see the contact list without learning where those nodes are. Migration 135 backfills the flag for anyone who already had `nodes` read on a MeshCore source, so no current user loses map access on upgrade; new grants must set it explicitly. (#4560, closes #4559)

### Fixed
- **Marker clicks gate on crowding, not zoom alone** — an isolated marker opens its popup on the first click at any zoom instead of being withheld below the threshold. (#4563, closes #4551)
- **Zoom-to-fit no longer uses the locate-me crosshair icon**, which reads as "center on my GPS location" in every mapping UI. (#4564, closes #4562)
- **MeshCore contact Last Heard updates on incoming direct messages.** (#4554, closes #4553)
- **Analyzer Observer hot-swaps its publisher when the signing key changes** instead of requiring a source disable/re-enable cycle. (#4544, closes #4543)
- **DeviceMetadata arriving before MyNodeInfo is buffered** rather than dropped. (#4548)
- **Remote admin no longer implies it knows a remote node's favorite/ignored state** — the admin protocol has no readback for those flags. (#4542, closes #4511)

### Tests
- System tests moved off the v1 API root paths removed in 4.14, and `/api/upgrade/*` corrected from the transitional `410` to its post-removal `404`. Because a 404 body is not JSON, every affected assertion had been dying inside `jq` with an opaque parse error. (#4565)

## [4.14.0] - 2026-08-03

> Backfilled. This section covers everything between 4.13.2 and the 4.14.0 release, including the work released through the 4.13.3-rc1…rc6 candidates — 4.13.3 never shipped as a stable release, so those changes landed in 4.14.0.

### Removed
- **The two 4.13 grace-period shims are gone.** The v1 API root paths (`/api/v1/nodes?sourceId=…` and siblings) now 404 — use the per-source shape `/api/v1/sources/{sourceId}/…`. The `/api/upgrade/*` endpoints, which returned `410 FEATURE_RETIRED` for one release after auto-upgrade was retired in 4.13, are removed entirely. (#4189, closes #4117)

### Added
- **MeshCore Analyzer Observer** — a MeshCore Companion source can now publish the packets it hears to a MeshCore Analyzer MQTT broker (FL Mesh, LetsMesh, or compatible), so your node counts as a regional observer. Authentication uses a short-lived Ed25519 token signed with the node's own signing key — imported from the connected device or pasted by hand, stored encrypted, and never returned by any API. Configure the broker URL, IATA region, and token audience per source in the Dashboard edit modal; manage the signing key and watch live connection/publish counters on the source's MeshCore → Configuration page. Enabling or editing the observer hot-swaps the publisher without bouncing the radio link. **Observation-only**: MeshMonitor never subscribes to the broker or injects broker traffic onto the mesh, and the feature is Companion-only (Repeaters can't export a signing key). See the [Analyzer Observer guide](https://meshmonitor.org/features/meshcore-analyzer-observer). (#4457)
- **Unified per-source navigation** — Meshtastic and MeshCore sources now share one navigation system, including the phone bottom bar. (#4473)
- **Remote admin: distinct ACK outcomes and opt-in auto-retry**, with the retry-attempt controls exposed in the UI. (#4487, #4492)
- **Position provenance in Node Details** — where a node's position came from, and how accurate it is, shown on the badge. (#4432, #4498)
- **MeshCore: SNR and RSSI on directly-received messages.** (#4504)
- **MeshCore: discovery sweeps show which nodes answered.** (#4516)
- **Packet Monitor: type-to-filter node filters** instead of a native scroll dropdown. (closes #4512)

### Changed
- **Protobuf pin refreshed** to `develop@6ceceae`, honoring explicit `rx_rssi` presence (absent ≠ 0).
- **The `:dev` Docker tag now follows stable releases too** — previously `:dev` moved only on pre-releases (RCs), so between a stable cut and the next RC the fast track sat on an image *older* than `:latest`. Users on `:dev` had to wait for the next RC to receive a stable release's fixes. Every published release, stable or pre-release, now updates `:dev`, making the fast track a superset of the stable track: `:dev` is never behind `:latest` and never moves backwards. `:latest` and the rolling `:4` / `:4.13` tags are unchanged — they still move only on stable releases.

### Fixed
- **Map Analysis 3D: view state, Follow, and basemap switching** — the 3D branch of the Map Analysis canvas had never been given the plumbing the 2D branch has, so three things went wrong at once. Switching to 3D discarded your view and re-centered on the Default Map Center (or, with none configured, a hardcoded `[30, -90]`); the **Follow** and **Auto-zoom** buttons did nothing, because the follow controller was only mounted inside the 2D map; and the tileset selector wasn't rendered in 3D, so basemaps couldn't be switched without dropping back to 2D. Both map surfaces now publish their live camera into a shared view state, so 2D↔3D switches open where you were looking — with pitch and bearing preserved across a 3D → 2D → 3D round-trip — Follow/Auto-zoom and the **Resume follow** affordance work in 3D against the MapLibre camera, and the tileset selector is mounted in 3D. Layers the 3D canvas genuinely can't draw (heatmap, trails, hop shading, SNR overlay, accuracy regions, polar grid, waypoints, ATAK contacts) now show their toggle greyed out with a "2D view only" tooltip instead of appearing to work; their state is left untouched for the switch back. (#4371)
- **3D map showed a blank basemap on some tilesets (CSP)** — selecting the **OSM Humanitarian** tileset and switching to 3D rendered nothing and filled the console with `Refused to connect because it violates the document's Content Security Policy`. The `connect-src` allowlist of built-in tile hosts had drifted from the tileset catalog and never included `tile.openstreetmap.fr`. This was invisible in 2D because the two map surfaces load tiles through different CSP directives: Leaflet uses `<img>` (`img-src`, which allows any host), MapLibre uses `fetch` (`connect-src`). A custom tileset whose URL used the `{s}` subdomain placeholder failed the same way, since the derived CSP source kept the literal `{s}.` and matched nothing. Both are fixed, and the CSP tests now import the real tileset catalog so a newly added tileset can't ship without its `connect-src` entry. (#4371)
- **News popup links pointed at the local instance** — blog posts link with site-root-relative paths (`/features/atak`) because that is what the docs site wants, and the news feed copied post bodies verbatim. Rendered inside MeshMonitor, those paths resolved against the instance's own base URL and 404'd instead of opening meshmonitor.org. This affected 13 of the 45 feed items, including every inline image. The feed generator now absolutizes root-relative links, images, reference definitions, and raw `href`/`src` attributes; the News popup also rewrites them on render so items already published work without waiting for a docs rebuild. Protocol-relative, absolute, anchor, and `mailto:` targets are untouched.
- **Remote-admin commands, config import and session passkey decoupled from the HTTP request** — long-running admin work no longer dies with the request that started it. (#4482)
- **Admin messages send at the node's configured hop limit** instead of a fixed default.
- **`GET /stats` returned 500 whenever `sourceId` was omitted.**
- **Null Island position estimates were shown as real positions.**
- **MeshCore: per-channel permissions honored on channel messages.**
- **MeshCore: a stale reply could be painted onto the wrong contact.** (closes #4517)
- **MeshCore: zero-hop ping results followed a contact change.** (closes #4514)
- **MeshCore: hop, route and scope preserved in channel message history.**
- **MeshCore: anon auth banner, channel-sync data loss, and reply/trigger ordering.**
- **MeshCore: channel view opened mid-list and Delete appeared to do nothing.**
- **Automations: "On channels" now matches the Primary/unnamed channel.** (#4507)
- **PWA: notification clicks deep-link to the source route.** (#4463)
- **iOS PWA: bottom-nav safe area and map-controls clearance.**
- **Messaging: loading older messages no longer force-scrolls to the bottom.**
- **Restored the send-message button icon.** (#4478)

## [4.13.2] - 2026-07-27

### Added
- **MeshCore Virtual Node: optional PKI private-key export** — tools that authenticate as the node itself (for example Remote-Terminal's community MQTT bridge) ask the connected radio for its Ed25519 private key via `ExportPrivateKey(23)`. The Virtual Node had no case for that command, so those tools reported "connecting through a proxy that doesn't forward the key-export command". A new MeshCore-only virtual-node gate, **Allow PKI export** (`virtualNode.allowPkiExport`, default **off**), serves the key over the same path as the existing REST export route, and writes an audit row per export. With the gate off the Virtual Node replies `Disabled(15)` — byte-identical to firmware built without `ENABLE_PRIVATE_KEY_EXPORT` — so apps show an accurate "unavailable" instead of hanging. Deliberately **not** folded into `allowAdminCommands`: admin commands let a client change the node, the private key lets a client permanently become it. The virtual-node port has no client authentication, so treat this as trusted-network-only. (#3933, #4366)
- **NodeInfo Enrichment: row-click copy preview** — clicking a row in the NodeInfo Enrichment report now opens the standard Copy NodeInfo dialog as a preview of that row's fix: the donor source is preselected, the row's fillable fields are pre-checked, and every field's current vs. incoming value is shown before anything is written. The copy-candidates API additionally returns the target source's current record to back the dialog's "Current" column. (#3837 follow-up)
- **ATAK / CoT feed (Phase 3 of #3691)** — a new settings-gated **ATAK / CoT Feed** (Settings, default off) runs a plaintext TCP server (`cotFeedPort`, default `8088`) that streams Cursor-on-Target `<event>` XML to ATAK/WinTAK clients added as a network input. The feed sends a full snapshot on connect and re-sends it every 30 seconds, covering every ATAK contact (Phase 2, all sources), every positioned Meshtastic node (all sources, including MQTT), and every positioned MeshCore node — a stable `MESHMON-<sourceId>-<nodeId>` uid per event. Events go stale at last-seen + 15 minutes for ATAK contacts and last-heard + 60 minutes for mesh nodes; private position overrides are never included. No authentication or encryption — document as a trusted-network-only feature; max 16 concurrent clients. (#3691)
- **ATAK contacts on the map (Phase 2 of #3691)** — positions reported over the Meshtastic ATAK plugin (TAKPacket PLI) now persist as per-source **ATAK contacts** (migration 127, `atak_contacts`) and render as team-colored callsign markers on the Nodes map, Dashboard map, and Map Analysis canvas via a new **Show ATAK Contacts** toggle (default off). Popups show callsign, team, role, battery, course, speed, altitude, and last-seen; contacts dim with a STALE badge after 15 minutes without a report and are purged after 24 hours. Served at `GET /api/sources/:id/atak/contacts` (per-source `nodes:read`). (#3691)
- **ATAK packet decoding (Phase 1 of #3691)** — Meshtastic ATAK-plugin packets (portnum 72, `TAKPacket`) are now decoded: the Packet Monitor shows per-variant previews (`[ATAK PLI …]` positions, `[ATAK GeoChat …]` chat, receipts, `detail` payloads) with the full decoded packet in the detail view, and ATAK **GeoChat** messages are persisted into Messages (channel or DM per the mesh envelope, text prefixed `[ATAK <callsign>]`, push notifications included). Third-party ATAK Forwarder (257) is identified by name. Phase 1 labeled ATAK V2 (portnum 78) without decoding it; the **ATAK V2 decoding** entry below adds the decoder, also in this release. (#3691)
- **Configurator: Portainer Stack export format** — the Docker Compose Configurator gains an "Export format" toggle (`docker-compose` / `Portainer Stack`). Portainer Stack mode outputs a single YAML to paste into Portainer's stack web editor (no `.env` file), drops `env_file: .env`, and surfaces a callout listing the environment variables to set in Portainer's own "Environment variables" form (SESSION_SECRET, DB credentials, BLE address as applicable). The docker-compose output is unchanged. (#3724)
- **MeshCore Auto-Responder: per-trigger pre-send delay** — each Auto-Responder trigger gains a "Pre-Send Delay" (0–120s, `0` = immediate), mirroring Auto-Acknowledge's. The responder waits the configured time after a match before replying so a relaying repeater can finish its own transmission first; the delay applies once per fire, ahead of both text and script responses. (#3953)
- **MeshCore: `{ROUTE_NAMES}` and `{HASH_SIZE}` automation reply tokens** — `{ROUTE_NAMES}` expands the relay-hash chain like `{ROUTE}` but resolves each hop to the matching repeater/room-server name from the contact list (unknown hashes stay raw hex; when several repeaters share a hash prefix, the one closest to the neighbouring hops' positions is picked as a best guess). `{HASH_SIZE}` reports the per-hop path-hash width in bytes (1–3) that the original sender stamped into the packet. Available in Auto-Acknowledge and Auto-Responder templates.
- **MeshCore: clickable message route with repeater names** — the relay-hash chain on a received channel/DM message is now clickable and opens a route-detail popup showing the message's reception details and the route expanded per hop into repeater/room-server names, using the same resolution (and collision best-guess) as the `{ROUTE_NAMES}` token.
- **MeshCore: packet-flow mini map in the route popup** — when every relay hop resolves to a positioned contact, the route-detail popup adds a small map tracing the packet's geospatial flow across the relays with numbered, labeled hop markers; the sender and local node are included as endpoints when their positions are known. (#4276 follow-up)
- **ATAK V2 decoding (portnum 78)** — `TAKPacketV2` packets are now fully decoded. The V2 protocol compresses each payload with zstd against a shared pre-trained dictionary, vendored as a git submodule (`meshtastic/TAKPacket-SDK`). Decoded V2 packets show `[ATAK V2 PLI …]`, `[ATAK V2 GeoChat …]`, and `[ATAK V2 marker/route/CASEVAC/EMERGENCY/…]` previews in the Packet Monitor, and feed the same contact markers and CoT feed as V1. (#4317)
- **Receive-only mode: MeshMonitor honors `lora.tx_enabled`** — a node configured with TX disabled is now respected end to end instead of failing at the radio. A central server-side guard rejects every transmit path (messages, traceroutes, admin commands, announcements, auto-ack), the UI disables transmit-dependent controls with an explanation rather than letting them fail silently, and the Automations source summary carries a `txEnabled` badge. Config import preserves the device's real TX state by fetching live remote LoRa config rather than guessing. See the new [Receive-only mode](https://meshmonitor.org/features/receive-only-mode) guide. (#4294, #4315)
- **MQTT: ok_to_mqtt gateway violation detection** — MeshMonitor now detects gateways that uplink packets from nodes that opted out via `ok_to_mqtt=false`. Violations are flagged on the packet in the MQTT Packet Monitor, recorded with 90 days of durable history (migration 128), and rolled up into an **ok_to_mqtt Violations** report under Analysis & Reports with per-gateway and per-packet views, node names, CSV export, and SQL-side paging and sorting. (#4114, #4330)
- **MQTT: configurable downlink hop-limit override** — the embedded broker's zero-hop injection toggle becomes a numeric `hop_limit` override (0–7) applied to downlinked packets, so you can pick any hop budget instead of choosing between zero-hop and byte-for-byte passthrough. The old zero-hop setting maps to `0`. (#4081)
- **Map Analysis: 3D terrain view** — Map Analysis gains a 3D mode built on MapLibre with real terrain from a server-side DEM tile proxy, adjustable vertical exaggeration, and full layer parity with the 2D view: node markers, neighbor links, and traceroute paths all render in 3D with the same selection behavior. Falls back cleanly on hardware without WebGL. (#3826)
- **Map Analysis: Terrain Link Profile refinements** — antenna height above ground now seeds from the node's own reported altitude minus DEM ground elevation (labeled "from node"), neighbor links are clickable via an invisible wide hit-line so thin dashed links can actually be picked, and route segments support terrain analysis. (#4253, #4254)
- **NodeInfo Enrichment report** — a new Analysis & Reports entry that finds nodes whose record on one source has fields another source could fill (long name, short name, hardware model, role, public key), ranks the best donor per gap, and applies the fix through the existing Copy NodeInfo path. (#3837)
- **Copy NodeInfo: per-field selection and overwrite** — pick exactly which fields to copy, refresh a field that is already populated (previously impossible), and see the MAC address rendered correctly instead of as raw bytes. (#4244)
- **Share a node as a Meshtastic contact (QR or URL)** — the node detail card gains a **Share contact** action that renders the node as a standard Meshtastic contact QR code and a `https://meshtastic.org/v/#…` URL (base64url-encoded `SharedContact` protobuf), so you can add it to a phone or another node without typing a public key by hand. (#4327)
- **Auto-Acknowledge: configurable DM resend attempts** — the previously hardcoded 3-attempt cap on direct-message resends becomes a setting (`autoAckMaxAttempts`), bounded to 1–3 server-side so it cannot be turned into a repeat-broadcast mechanism. Channel sends stay at a single attempt. (#4266)
- **Messages: reactor short names and richer sender labels** — emoji reactions now show the reacting node's short name next to the emoji instead of hiding it in a hover tooltip (unusable on touch), and Unified Messages sender labels show short name alongside long name. (#4243, #4193)
- **MQTT: auto-delete-by-distance now applies at ingest** — a node beyond the source's configured radius is dropped as it arrives rather than waiting for the periodic sweep, so it never appears on the map in the first place. (#3900)

### Changed
- **Maps: ROUTER_LATE is now distinguishable from ROUTER, and unmessageable nodes show a badge** — On every map, a `ROUTER_LATE` node keeps the repeater-tower glyph but gains a small clock badge marking its delayed / lower-priority rebroadcast role, so it no longer renders identically to a plain `ROUTER` (which shared one icon since #4076). Separately, any node that reports `is_unmessagable` (routers, repeaters, sensors, etc. that cannot receive DMs) now shows a small "no direct messages" ban badge in the marker's top-right corner — previously this was only visible in the Nodes list. Both apply to the Map Analysis, Dashboard, and Nodes maps in both pin styles. (#4295, deferred from #3684)
- **Packet/route detail modals are now accessible dialogs** — the MeshCore packet-decode, MQTT packet-detail, and MeshCore route-detail modals gained `role="dialog"`/`aria-modal` semantics, Escape-to-close, a Tab focus trap, and focus restore to the triggering element (shared `useDialogA11y` hook, mirroring `common/Modal`). (#4276 follow-up)
- **The Nodes tab is now called Map** — the tab is a map with a node list beside it, and the old name sent people looking for a table. Deep links to `#nodes` still work. (#4325)
- **One icon system across the app** — app-owned interface glyphs moved from hardcoded emoji and Unicode stand-ins to a shared `UiIcon` component with a lint rule that blocks new hardcoded glyphs. Icons now render at a consistent size, weight, and color in every surface, and follow the theme. (#4217)
- **Documentation** — new guides for [ATAK / CoT](https://meshmonitor.org/features/atak) and [Receive-only mode](https://meshmonitor.org/features/receive-only-mode); the ok_to_mqtt report, 3D map, Link Profile, contact sharing, Portainer Stack export, Auto-Ack resend attempts, the MeshCore `{ROUTE}`/`{ROUTE_NAMES}`/`{HASH_SIZE}` tokens, and the [Virtual Node PKI export gate](https://meshmonitor.org/configuration/virtual-node#pki-private-key-export-meshcore) are all documented.
- **Internal: server and frontend restructuring (#3962, #3502)** — no user-visible behavior change, but a large amount of the codebase moved. `server.ts` shed its inline route handlers into route modules; `MeshtasticManager` shed announce scheduling, admin-ack correlation, MQTT bridging, NodeDB maintenance, and device/remote-admin config into services; connection lifecycle runs through an explicit state machine; the frontend moved from `activeTab` render gates to real routes, SettingsTab collapsed 49 mirrored `useState` hooks into one draft reducer, every raw `fetch()` in components and pages moved to `ApiService`, and context providers memoize their values. (#3962, #3502)
- **CI: GitHub Actions pinned to commit SHAs, Node 20 dropped from the test matrix** — nothing MeshMonitor ships runs Node 20 (Docker is Node 24, armv7 is Node 22), so the matrix now covers 22/24/25. (#4283, #4361)

### Fixed
- **Every PKI direct message was favoriting its recipient on the radio** — MeshMonitor pushed an `add_contact` admin message before *every* PKI-encrypted DM without checking whether the radio already held that peer's key. That is not a free no-op: the firmware's `NodeDB::addFromContact()` sets `is_favorite = true` to shield the new entry from NodeDB eviction, so every DM — including every automated Auto-Ack reply — re-favorited its recipient, and the favorite then came back through the NodeInfo downsync. It looked like foreign device state leaking in, and it explained the reported symptom (every DM recipient favorited regardless of hop count or role) that the 0-hop auto-favorite feature could not. MeshMonitor now tracks which nodes the radio has positive evidence of holding a key for — kept deliberately separate from "the radio knows this node exists", since it can know a node without its key — and pushes the contact only when the key is genuinely absent. Evidence is invalidated on connection reset and on a key-repair purge, so PKI DMs keep working in every case that previously depended on the unconditional push. The `isFavorite` downsync itself is untouched. (#4368)
- **Solar Monitoring: nodes no longer show as bare hex IDs when one source lacks their NodeInfo** — the report's display-name map is built from every source's record of each node, and a source that never received a node's NodeInfo (blank long/short name, common on MQTT bridges) could overwrite the real name from another source with the `!hexid` fallback, depending on row order. Name resolution now prefers any source's longName over any shortName and never lets a blank row clobber a known name.
- **Dashboard: MeshCore ghost markers no longer appear on every source's map** — every MeshCore node reaches the dashboard map with `nodeNum` 0, so the marker-key scheme (`sourceId:nodeNum`) collapsed all of a source's MeshCore nodes onto a single React key; React's duplicate-key reconciliation then duplicated markers and failed to unmount them when the selected source changed, leaving stale MeshCore markers on the Unified map and every other source's map. MeshCore markers are now keyed by their public-key identity (matching the Map Analysis marker layer), so each source's map shows exactly its own nodes. (#4234)
- **PostgreSQL and MySQL replayed every migration on every boot** — the `settingsKey` idempotency guard was SQLite-only, so both other backends re-ran all 128 migrations at each start. Migration 030 rebuilds `route_segments` unconditionally, which meant it wiped and reinserted the whole table (865k rows on one reporting install) on every restart. Both backends now record applied migrations in a ledger, matching SQLite. **PostgreSQL and MySQL users should take this release.** (#4233)
- **API tokens now work on legacy `/api` endpoints** — Bearer tokens were only read by the `/api/v1/*` middleware, so a token presented to a legacy endpoint fell through to anonymous. Both middlewares now resolve a user from the token. (#4259)
- **Map: nodes could get stuck hidden, and last-seen ignored transport** — a favorited, freshly-heard node with `hideFromMap=false` could refuse to appear, and visibility toggles could deadlock. Last-seen timestamps are now tracked per transport (RF/UDP/MQTT) with decay, so the RF/UDP/MQTT filters reflect how a node was actually heard. (#4240)
- **Map: waypoint placement no longer loses the click to an overlay** — clicking to place a waypoint over a GeoJSON feature opened the feature's popup instead. Leaflet's popup handler stops the event before it reaches the map, so placement mode now makes overlay geometry click-through and the pick always wins. (#4342)
- **Map: "Show Traceroute" silently changed what clicking a node does** — the traceroute click-mode is now surfaced in the UI, and unmessageable nodes no longer block access to their detail card. (#4326)
- **Map: the mobile node list can be dragged to full width** — three separate limits capped it at roughly half the screen on a phone. (#4339)
- **Map Styles: activation UI, label collision, and Dashboard styling** — map-style state moved into `SettingsContext` so every surface shares it, the Activate action reflects the active style, and colliding labels and Dashboard styling are fixed. (#4348)
- **Messages: "Send DM" now focuses the compose box** — the focus request arrived before the textarea mounted, so it landed on nothing. (#4325)
- **Messages: a reply to a missing parent shows the reply box** — the preview was gated on the parent existing, so a message whose parent was never received (or has been purged) rendered without one. It now shows "Unknown message". (#4245)
- **Messages: long name no longer detaches from its bubble on touch devices** — on no-hover displays the action row renders in normal flow, which split the sender name from the bubble it belongs to. (#4311)
- **Security: stale security-risk warnings can be cleared** — the duplicate-key/low-entropy warning bar and badge had no action anywhere, so a warning about a since-resolved risk stayed forever. Both now offer a Clear action. (#4302)
- **Security: no more false duplicate-key warning after a 2.8 NodeNum renumber** — 2.8 firmware renumbers a node to `crc32(publicKey)` on first boot while keeping its key, which looked exactly like key duplication. That specific pattern is now recognized and suppressed. (#4251)
- **Dashboard: MeshCore favorites are no longer discarded** — the node projection hardcoded `isFavorite: false` for MeshCore nodes, throwing away the flag the manager already returns. (#4240 follow-up)
- **Icon migration follow-ups** — the channel dropdown regained compact glyphs (native `<option>` elements cannot render SVG icons, so every entry had become a bracketed sentence), text spacing left behind by stripped glyphs is repaired, and four status indicators the lint rule had skipped are now covered. (#4258, #4238, #4255)
- **Helm: publishing a chart no longer wipes previously released versions** — `helm repo index` regenerated the index from a directory containing only the newest chart. The index is now merged with the published one, and a failed fetch of that index fails loudly instead of silently producing a one-entry index. (#4335, #4336, #4338)
- **Smaller apple-touch-icon and a standards-track PWA meta tag** — `logo.png` shipped at 1024×1024 for a 180×180 use. (#4359)
- **MapStyleManager is localized** — the last part of the Map Style settings surface still hardcoded in English. (#4363)

## [4.13.1] - 2026-07-20

Released 2026-07-20. These entries were shipped in 4.13.1 but never given their own section; recorded here after the fact. The [GitHub release notes](https://github.com/Yeraze/meshmonitor/releases/tag/v4.13.1) carry the full list, including the link-quality badges, Noise Floor, MEDIUM_TURBO, and the NeighborInfo-hijack telemetry retry.

### Added
- **Map Analysis: Terrain Link Profile tool** — pick two points (nodes or arbitrary map locations) to get a terrain elevation profile, line-of-sight, and Fresnel-zone chart, plus a full RF link budget (FSPL, antenna gains/heights, cable loss, RX sensitivity) with a clear/marginal/obstructed verdict, comparable to site.meshtastic.org's link-planning view. Frequency and RX sensitivity auto-fill per source (Meshtastic region/modem-preset, MeshCore radio config) with a "from &lt;source&gt;" provenance hint, always overridable by hand; the picked link on the map recolors to match the verdict once computed. (#4111, #4143, #4147)
- **Elevation source settings** — a new admin-only **Elevation / Terrain** settings section enables/disables the Link Profile tool's terrain data and lets you point it at a custom DEM source (tile-template or Open-Topo-Data-compatible JSON API), with a Test button reporting the detected source type, sample elevation, and latency. Defaults to the public AWS Terrarium (SRTM-derived) tile set; all fetches happen server-side through the existing SSRF-guarded outbound path. (#4111)
- **Packet Monitor: XEdDSA signature shield (firmware 2.8)** — packets whose XEdDSA signature the device verified (`MeshPacket.xeddsa_signed`, firmware 2.8+) now show a 🛡️ shield in the packet list and a `xeddsa_signed` field in the packet detail view, mirroring the official mobile apps' signed-broadcast indicator. Persisted per packet (migration 125); packets from pre-2.8 firmware carry no flag and show no indicator. (#3923)
- **MeshBeacon packets (firmware 2.8) decode in the Packet Monitor** — MESH_BEACON_APP payloads now decode into the beacon text and any channel/preset "offer", shown in the packet list preview with the full decoded payload in the packet detail view. Beacons are not yet stored as messages or given a dedicated view — that design question stays open on #3854 until real-world 2.8 beacon traffic exists. (#3854)

### Changed
- **Protobufs: submodule pinned to a 2.8-preview commit (develop@ba16bfc)** — unlocks implementing Meshtastic 2.8 features (MeshBeacon, XEdDSA signing display, warm-tier NodeDB) ahead of the stable protobufs tag. Fully backward compatible for 2.7 users: the one breaking upstream change in the range (removal of the v2.7.x `TrafficManagementConfig` bool-toggle fields) is neutralized by a load-time schema patch that restores those fields, keeping Traffic Management encode/decode byte-for-byte identical to v2.7.26 against shipping 2.7-alpha firmware (regression-tested at the wire level). The pin will be retargeted to the official 2.8 tag when it lands. (#3548, #3854, #3923)
- **Maps: obscured-GPS marker offset now scales with cell crowding and is distance-capped** — refines the within-cell declutter offset for low-precision (`precision_bits`) markers. The jitter magnitude now grows *logarithmically* with how many nodes share a precision cell (a busier cell spreads wider; a barely-shared one nudges only slightly), and is capped at the size of a 15-bit cell (~1,456 m). Previously the offset scaled to the node's own cell, so a very coarse-precision node (bits 1–14) could be flung kilometers — or, at the extreme, continent-scale — from the point it reported. Markers at 15+ bits are unchanged, and the drawn accuracy rectangle stays honest (only the marker offset is bounded, so it still lands inside the square). Because a node is only offset when it shares a cell with others of the *same* precision, two overlapping but differently-sized accuracy regions are never pushed closer together than their true centers. (#4155)

### Fixed
- **LONG_MODERATE default-channel name corrected to firmware's "LongMod"** — MeshMonitor's preset→channel-name tables carried "LongModerate", but the firmware (`DisplayFormatters.cpp`) derives "LongMod" for unnamed channels on that preset. Since this string feeds the DJB2 frequency-slot hash and MQTT channelId derivation, LONG_MODERATE nodes previously showed a wrong computed frequency slot. The three drifting copies of this table are now consolidated into one firmware-verified canonical map (also extending it through LongTurbo/LiteFast/LiteSlow/NarrowFast/NarrowSlow/TinyFast/TinySlow/MediumTurbo). (#3854 follow-up)
- **Map Analysis: heatmap/coverage overlay no longer shows density for deleted nodes** — position telemetry is not cascade-deleted when a node is removed, so bulk deletes that skip telemetry ("Clean up inactive nodes", "Prune Outside ROI") left orphaned lat/lon rows behind. The #4163 fix gated hidden-but-live nodes; it could not gate *deleted* nodes because their node record is gone. The heatmap and position-trail queries now drop any position whose owning node no longer exists (for every user, admins included) — a markerless position contributes no density — covering both existing orphaned rows and any future ones. (#4163)
- **Map Analysis: implausible DEM elevation values no longer distort the Link Profile chart** — open-water/void artifacts in some elevation tile sources (observed as extreme negative spikes, e.g. −12000 m over Lake Pontchartrain) are now discarded server-side instead of blowing out the chart's vertical scale. (#4111)

## [4.13.0] - 2026-07-15

### Added
- **Map Analysis: node selection, emphasis, and Follow mode** — Clicking a node on Map Analysis now selects and emphasizes it (its links highlighted, unrelated clutter de-emphasized), and a new **Follow** control keeps a chosen node in view as new positions arrive, with optional auto-zoom. (#3788, #4010, #4012)
- **Map: node-to-node distance measurement tool** — All maps gain a measure tool that reports the line-of-sight distance between any two nodes. (#3636, #4013)
- **Map: polar grid overlay** — Map Analysis and the Unified map (and, post-consolidation, the MeshCore map) gain an optional polar range-ring/bearing grid overlay. (#3971, #3983, #4071)
- **MeshCore: delete and purge messages** — Messages can now be deleted individually, per conversation, or purged entirely. (#3981, #3984)
- **MeshCore: automatic send retries** — Direct messages that miss their ack are automatically retried, first on the same path and then via flood (#3980); automated channel sends (Auto-Responder, automations, Timed Events) gain an opt-in auto-retry with an exact decrypt-and-match echo check so 'repeaters relayed' echoes are never misread as delivery (#3979, #3987, #3988).
- **MeshCore Virtual Node: status requests and neighbour queries** — Extends the app-facing command surface from 4.12.5: `SendStatusReq` status requests and binary `GetNeighbours` queries from a companion app are now relayed to the physical node instead of being rejected. (#3904, #3991, #3993)
- **MeshCore: configurable CLI reply timeout** — How long MeshMonitor waits for a repeater CLI reply is now a per-source setting instead of a fixed 15 seconds, honored by both the remote-admin console and the Virtual Node CLI relay. (#4027, #4033, #4107)
- **MeshCore: collapsible node list** — The Node Details contact list can be collapsed, so the map is reachable on mobile without first selecting a node. (#4079)
- **Automation: multi-channel message triggers** — A message trigger can now match an OR-list of channels instead of exactly one. (#3974, #3982)
- **Automation: scheduled device-reboot action** — Automations can schedule a device reboot (e.g. a nightly cron-driven reboot of a flaky node). (#3995, #4002)
- **Automation: "Send via sources" selector on the tapback action** — Tapback reactions can be routed through an explicit set of sources, matching the send-message action. (#3997)
- **Config: UDP broadcast network setting exposed** — The device's UDP-over-LAN mesh option (`enabled_protocols`) can now be toggled from the Network configuration page. (#4113)
- **MeshCore Auto-Pathfinding: restrict path discovery / neighbor queries to a subset of contacts** — Auto-Pathfinding previously ran `discover_path`/`get_neighbours` against *every* Companion and Repeater contact each cycle, spending mesh airtime and cycle time on nodes the operator has no interest in. A new opt-in **Filter target contacts** control (modeled on Meshtastic's Auto-Traceroute filter) narrows the targets by any combination of: a searchable specific-contact allowlist, a name regex, a last-heard window, a cached-route hop range (contacts with an unknown/flood route are excluded), and a minimum RSSI/SNR signal threshold. Last-heard/hop/signal narrow the pool, then the allowlist and name-regex include contacts matching either; a live preview shows the resulting target count. Fully backward compatible — with the filter off, all contacts are targeted as before. Settings are per-source (allowlist in a dedicated table, the rest as per-source settings). (#4024)

### Fixed
- **Low-battery and inactive-node alerts no longer silently vanish when notification preferences are split across sources** — Notification preferences are stored per (user, source), and the low-battery pipeline's three stages (eligibility, node matching, delivery) each read a *different* row: a user whose "Notify on Low Battery" flag, monitored-node list, and Apprise configuration were saved from different source pages passed every check in the UI yet never received an alert — with no log output (reported five times: #3417, #3462, #3671, #3884, #4020). Eligibility now triggers when *any* of the user's rows has the flag, monitored nodes are the union across all rows, thresholds resolve exact-source → default → first row, and delivery no longer re-checks the flag against a single row — the check and delivery stages can no longer disagree. Source-scoped broadcasts (new node, traceroute, server events) additionally fall back to the default-source preferences row when a source has no row of its own, and diagnostics now log a per-user preferences-row summary (hourly, counts only) whenever a check cycle skips someone, so a single log excerpt shows exactly why. (#4020)
- **Notification preferences: leftover one-row-per-user constraint from old databases** — SQLite databases created before per-source preferences kept an inline `UNIQUE(user_id)` autoindex that migration 079 missed, so saving preferences for a second source could fail; the constraint is now removed. (#4045)
- **Map: popups no longer collapse spiderfied clusters, and fully-obscured markers are reachable** — Opening a node popup no longer auto-collapses a spiderfied marker cluster, and a marker hidden exactly beneath another is offset so it can be clicked — applied across all maps. (#4015, #4016, #4022, #4028)
- **Map: clicking a node no longer snaps the view back or freezes interaction** — A user gesture (pan/zoom) during the fly-to-node animation now cancels the centering instead of being overridden moments later, the pan targets the actual (possibly offset) marker, and post-consolidation regressions in wheel zoom, zoom-to-node, and stale-chunk reload self-healing were fixed. (#4071, #4080, #4082, #4098)
- **Map: invalid node positions are filtered out** — Nodes at Null Island (0,0) or with out-of-range coordinates are excluded from markers *and* from route/neighbor line endpoints (lines no longer run off to 0,0), guarded at both repository write and read, including the MeshCore live-contact overlay. (#4077, #4078, #4099, #4101, #4103)
- **Map: `ROUTER_LATE` nodes render with the repeater tower icon** on the Nodes tab and Dashboard maps. (#4075, #4076)
- **Map: switching tilesets no longer remounts the raster tile layer**, which aborted in-flight tiles and flickered the whole map. (#4097)
- **Dashboard map: neighbor lines honor the configured map endpoint** instead of a hardcoded one — thanks @temalo. (#4055)
- **MeshCore: automation DM triggers now populate `fromName`**, so name-based conditions and `{NAME}`-style tokens work for direct messages. (#3978)
- **MeshCore: replies to unnameable trigger scopes are sent unscoped** — Match-scope replies no longer fail when the triggering scope has no representable name. (#3998, #4003)
- **MeshCore: danger-command guard no longer fires on dotted config-path arguments** (e.g. `set lora.freq …`), and the non-functional Stats quick-action was removed from the remote console. (#4029, #4031)
- **MeshCore: automation DM destinations resolve as public-key strings** — Destinations were being coerced through `Number()`, corrupting pubkey-addressed sends. (#4019)
- **MeshCore Virtual Node: boot race and listen-error zombie state** — The VN server could come up half-initialized or, after a failed listen, stay registered but dead; both paths are fixed. (#4001)
- **MeshCore Virtual Node: login relays the admin flag and firmware version level** — Companion apps now receive the full 14-byte `LoginSuccess` (admin bit + firmware level), so remote-admin UI unlocks correctly through the VN. (#4094, #4095)
- **MeshCore Virtual Node: CLI-type text messages relay via the CLI path** — `SendTxtMsg` frames with `txtType=CliData` were being forwarded as chat DMs; they now go through the CLI relay and honor the configurable CLI timeout. (#4106, #4107)
- **Auth: proxy-auth auto-provisioning failed on long-upgraded SQLite databases** — Installs created before the v3.7 schema baseline still carried a `CHECK (auth_provider IN ('local','oidc'))` constraint on `users`, so `PROXY_AUTH_ENABLED` user auto-provisioning crashed with a CHECK-constraint error. Migration 118 rebuilds the table without the stale constraint. (#4119, #4120)
- **Permissions: virtual-channel read grants honored everywhere** — Channel-database (decoded/virtual) channels use per-entry `canRead` grants, which several read surfaces (including polling) ignored — hiding those channels from non-admin users. All per-source read surfaces now honor them. (#4116)

### Changed
- **Map Consolidation: every map now shares one shell, one layer library, and one popup family** — The app's many map surfaces (Dashboard, Nodes tab, Map Analysis, MeshCore, Unified, embeds, pickers/editors) each hand-rolled their own map container, markers, traceroute drawing, and popups — which is why fixes historically landed on one map and missed the others. They now compose a single `BaseMap` shell, a shared layer library, a unified node-marker factory, and one popup family with per-technology sections. User-visible wins: traceroute rendering is identical on every map (embeds included), popups are consistent, and map fixes now apply everywhere at once. (#4047 epic: #4049, #4051, #4057, #4060, #4064, #4065, #4066, #4067, #4068)
- **Map: pan/zoom/spiderfy interaction polish** — Zoom is clamped to tileset limits, fly animations scale with distance, spiderfy is zoom-gated, and clusters re-spiderfy after a zoom instead of collapsing. (#4046, #4072)
- **BREAKING (HTTP API consumers): source-scoped endpoints now require an explicit `sourceId`** — A hardening pass across the HTTP API made per-source endpoints (telemetry read/delete, position override, neighbor info, security reads/clear, channel export and channel-write routes, packet lookup) require a `sourceId` parameter instead of silently defaulting to one source — several of these previously returned 500s or leaked cross-source data in multi-source deployments. The bundled web UI is fully wired; external scripts calling these endpoints must now pass `sourceId`. (#4053, #4054, #4056, #4058, #4059, #4061, #4062, #4063)
- **Docker tags: pre-releases now publish `:dev`; `:latest` only moves on stable releases** — Users tracking `:latest` no longer receive release candidates; track `:dev` to opt into RCs. Exact version tags (`:4.13.0`, `:4.13.0-rc3`) remain pinnable, and stable releases also move `:4` / `:4.13`. (#4102)
- **Internal: architecture remediation epic** — A large code-health pass with no intended behavior change: MeshCore managers join the one unified source-manager registry; API handlers standardize on a `{ success, error, code }` response envelope; fresh installs bootstrap by replaying the full migration chain (with a CI schema-drift tripwire keeping SQLite/PostgreSQL/MySQL aligned); the legacy synchronous database API and the `misc.ts` grab-bag were deleted; per-source database scoping now fails closed (queries must name a source or explicitly opt into cross-source); shared scheduler classes replace per-manager copies (heartbeat, announce, distance-delete); route tests run against real auth middleware; CI lint is blocking via a count-based ratchet; and the server gains a process-level `unhandledRejection`/`uncaughtException` safety net. (#3962: #3966–#3970, #3972, #3976, #3985, #3986, #3989, #3990, #3992, #4004, #4005, #4009, #4011, #4014, #4017, #4023, #4030, #4032, #4034, #4036, #4040, #4041, #4043, #4048)
- **Documentation refresh for 4.13** — Source-scoped API docs, the release-tracks explainer, the new Updating MeshMonitor guide, and accompanying blog posts. (#4105)
- **Translations updated from Hosted Weblate.** (#4006)
- **Dependencies:** bumped the production-dependencies group (9 updates) plus `helmet`, `protobufjs`, `lucide-react`, `re2`, and the TypeScript/ESLint dev toolchain; the `meshcore.js` fork is now pinned to a commit SHA. (#3969, #4083, #4084, #4085, #4087, #4088, #4089, #4090, #4092)
- **Container logs are far quieter at the default level.** Routine per-packet, per-request, and periodic-scheduler activity — plus the ~60-line environment dump printed on every boot — was logged at `info`, which is the production default, making Docker logs hard to use for support. That activity is now logged at `debug`; `info` is reserved for genuinely important, low-frequency events (startup/shutdown, source connect/disconnect, backups/restores/migrations, and deliberate actions taken), so an idle container is near-silent. A new `trace` level captures the full per-packet firehose. Raise verbosity for troubleshooting with `LOG_LEVEL=debug` (or `trace`) — no `NODE_ENV` change needed. As a side benefit, MeshCore message **bodies** are no longer written to logs (only sender/channel metadata and a length).
- **BREAKING (deployments behind a reverse proxy): `TRUST_PROXY` now defaults to `false`.** Previously, production builds trusted the first proxy hop when `TRUST_PROXY` was unset, which let a direct-connected client spoof `X-Forwarded-For` to bypass the auth brute-force limiter and poison audit attribution. Proxied deployments must now set `TRUST_PROXY` explicitly (`TRUST_PROXY=1` for a single proxy). Direct (non-proxied) deployments need no change.

### Security
- **Client no longer logs CSRF-token material or per-request noise to the browser console** — The API client logged on every mutation, including an 8-character prefix of the CSRF token; all hot-path `console.*` calls were removed and the remaining diagnostics routed through the environment-gated frontend logger with no token content. (#3970)

### Removed
- **BREAKING: In-app Auto-Upgrade has been retired.** The watchdog-sidecar upgrade system (`docker-compose.upgrade.yml`, the upgrader container, the unattended "upgrade immediately" setting, and the Settings → Auto Upgrade test panel) has been removed. It only ever supported one deployment shape, required root-equivalent Docker-socket access, and was structurally unreliable across real-world Docker environments — over half of its commit history was bug fixes. MeshMonitor still **checks** for updates server-side: an "Update available" banner now shows copy-pasteable instructions for your detected deployment (Docker / LXC / Kubernetes / bare metal), and the `upgrade-available` automation system event now fires even with no browser open, so you can wire webhook/ntfy/Apprise notifications. For unattended Docker updates, use Watchtower (see the new [Updating MeshMonitor](https://yeraze.github.io/meshmonitor/configuration/updating) guide, which includes a migration checklist for existing sidecar users — in short: drop the overlay from your compose command, `docker rm -f meshmonitor-upgrader`, and remove `AUTO_UPGRADE_ENABLED`). The old `/api/upgrade/*` endpoints return `410 FEATURE_RETIRED`; migration 117 drops the `upgrade_history` table; stale watchdog files under `/data` are cleaned automatically on first boot.

## [4.12.5] - 2026-07-06

### Added
- **MeshCore Virtual Node: send adverts, log in, trace paths, and request telemetry from a companion app** — Completes the app-facing command surface reported in #3904. A companion app connected to a MeshCore Virtual Node can now: broadcast a self-advert (`SendSelfAdvert`), log in to a remote node (`SendLogin` → `LoginSuccess`), trace a path (`SendTracePath` → `TraceData`), and request LPP telemetry (`SendTelemetryReq` → `TelemetryResponse`). These are relayed to the real node with the correct `Sent`→async-push handshake the app expects (correlated by the remote's public-key prefix, or by the app's own trace tag), instead of being rejected with `Err(UnsupportedCmd)`. Login/trace/telemetry/advert are not gated on **Allow admin commands** — a real node accepts them unconditionally. (#3904, #3959, #3961)
- **MeshCore Virtual Node: bridge the raw RX feed to companion apps** — The node's raw received-packet feed is now forwarded to connected apps as a `LogRxData`(0x88) push, so channel-finder / packet-inspection tools in the app work through the Virtual Node. (#3963, #3964)
- **LoRa: region-legality awareness for modem presets and amateur-radio regions** — The modem-preset picker now filters out presets that would be illegal for the selected region, and selecting a licensed amateur-radio region surfaces a warning. Adds `RegionCode` values 33–37 and corrects the `ITU2_2M` label. (#3924, #3927, #3928, #3930, #3936)
- **Nodes: per-node free-text notes** — Each node gains an editable free-text notes field. (#3921, #3932)
- **Messages: search conversations by content** — Conversations can be searched by message text; the in-tab content filter now also covers MeshCore direct messages. (#3922, #3931, #3935)
- **MeshCore packet-log export: decode unencrypted packet data** — Packet-log exports now decode the data of unencrypted packets instead of leaving them opaque. (#3937, #3939)
- **Automation: MeshCore scope condition + source resolution** — Automations gain a MeshCore scope condition (with a self-origin guard so a rule can't act on the node's own emitted events), and correctly resolve MeshCore sources from the manager registry. (#3914, #3915, #3917, #3920)

### Fixed
- **MeshCore: `clock sync` now sets the repeater to the real current time** — The `clock sync` CLI/quick-action set the repeater's RTC from the incoming command frame's timestamp, which is `0` over a direct serial link (always rejected) and the sending node's own drifted clock over remote admin — so the repeater ended up minutes behind or unchanged. MeshMonitor now issues the firmware's absolute `time <epoch>` command with the server's authoritative clock, and keeps the local Companion node's own RTC synced on connect and periodically. (#3954, #3957)
- **MeshCore: repeater SNR was reported 4× too high** — Repeater `last_snr` values are raw quarter-dB and are now divided by 4 before display, matching the units used everywhere else. (#3955, #3956)
- **MeshCore: static contact position no longer clobbers live GNSS telemetry fixes** — A saved static position for a contact could overwrite a fresher GPS fix from telemetry; live GNSS fixes now win. (#3909)
- **MeshCore: initial auto-connect now retries with backoff** — A missed first connection attempt is retried with backoff instead of leaving the source disconnected. (#3919)
- **Automation: a stored bad `filterNameRegex` can no longer brick automations** — An invalid saved name-filter regex is now handled gracefully instead of throwing and taking the automation engine down with it. (#3934, #3938)
- **Map: direct-heard SNR shown in the node hover tooltip** — The tooltip now surfaces the direct-heard SNR. (#3925, #3929)
- **Dashboard map: collapse toggle for the Features panel** — The map Features panel can now be collapsed. (#3912, #3913)
- **Hardware: rename hwModel 128 to `MESH_TRACKER_X1`** — Corrects the model name for hwModel 128. (#3952, #3958)
- **PirateWeatherADV example script: "read operation timed out" under Timed Events** — The bundled community script's per-request Nominatim/Pirate Weather `urlopen` timeouts (3s/4s/3s) were based on a stale "10-second script timeout" assumption; the actual Auto-Responder/Timed Event script kill timeout is 30 seconds. A slow upstream response could exceed the old socket timeouts long before the real kill signal, surfacing as `The read operation timed out`. Timeouts are bumped to 5s/8s/5s (named constants) and the misleading "10-second" comment/docs are corrected to 30 seconds throughout. (#3941, #3942)

### Changed
- **Translations updated from Hosted Weblate.** (#3601)
- **Dependencies:** bumped the production-dependencies group (8 updates) plus `@types/node`, `globals`, `@typescript-eslint/parser`, `puppeteer`, and `tsx`. (#3945, #3946, #3948, #3949, #3950, #3951)

## [4.12.4] - 2026-07-03

### Added
- **MeshCore Virtual Node: configure the physical node from a companion app** — Config/admin commands sent from a companion app connected to a MeshCore Virtual Node are now forwarded to the real node (gated on the source's **Allow admin commands** setting), instead of being silently dropped with an `unhandled frame: code=142`. Covers node rename, radio params, TX power, advertised position, channel setup, and the "other params" bundle (telemetry-visibility modes, advert location policy, manual-add-contacts). When the flag is off, the app now receives an explicit rejection rather than a hang. Also adds the previously-missing **Allow admin commands** checkbox to the MeshCore Edit Source dialog (it was absent and hardcoded off, so the setting could never be enabled from the web UI). (#3904, #3905, #3906, #3907, #3910)
- **Map: fade node markers by age instead of a hard cutoff** — On both the Dashboard map and Map Analysis, node markers now fade smoothly toward transparent as they age instead of popping in/out at the max-age threshold (Dashboard) or ignoring the time slider entirely (Map Analysis). Favorites stay fully opaque. (#3886, #3903)
- **MeshCore: node-type filter on the Node Details contact list** — A compact "Filter by node type" dropdown next to the search/sort controls lets users with many repeaters/sensors narrow the list to just their companions (or any node type). (#3890, #3897)
- **MeshCore: explicit "Unscoped" button when composing a channel message** — The channel "Send scope" control gains a discoverable one-click **Unscoped** option to send a channel message with no region scope. (#3888, #3898)
- **MeshCore: unread red-dot indicators on Channels + Node Details** — The MeshCore sub-toolbar now shows the unread red-dot on its Channels and Node Details icons (matching Meshtastic), and gains unread tracking for direct messages, which it previously lacked entirely. (#3891, #3895)
- **Automation: consolidated token reference block + MeshCore Auto-Responder token parity** — Each source's expansion tokens are consolidated into a single grouped reference block near the top of the Automation page (instead of drifting per-field legends), and MeshCore Auto-Responder can now expand reply-context tokens like `{HOPS}`/`{ROUTE}` that it previously couldn't. (#3892, #3894)

### Fixed
- **MeshCore: local companion node showed blank battery** — `getAllNodes()` pushed the live in-memory `get_self_info` node (which has no battery field) over the DB-persisted row instead of merging onto it, so the Node Info panel and dashboard saw the companion's own `batteryMv`/`uptimeSecs` as blank even though the telemetry poller was persisting them. The persisted row is now merged as a base, and the poller stamps `isLocalNode: true` so the flag reflects reality. Adds low-battery diagnostics. (#3884, #3896)
- **MeshCore: "Notify on Low Battery" never fired for Apprise-only / companion setups** — Closes two concrete gaps found by tracing the low-battery scan-and-deliver pipeline end-to-end, including making companion battery persistence observable and covering the Apprise-only delivery path. (#3884, #3899)
- **Auto-delete-by-distance was not truly per-source** — Only meshtastic_tcp sources ran a per-source scheduler; mqtt_broker, mqtt_bridge, and meshcore fell through to a global singleton that scanned nodes across all sources with the global threshold/home coordinate. Auto-delete-by-distance is now genuinely per-source for every source type. (#3901, #3902)
- **MeshCore Auto-Acknowledge: unresolvable trigger scope replied with the channel default instead of unscoped** — When a triggering message's scope couldn't be recovered at all (raw OTA bytes not correlated), "trigger" Reply Scope mode fell back to the channel default, so a genuinely-unscoped message from a peer repeater got a scoped reply back that the peer wouldn't forward. An unresolvable scope is now treated the same as a confirmed-unscoped trigger (reply unscoped); the same fix is mirrored in the Automation Engine's "match the triggering message's scope" mode. (#3887, #3889)

## [4.12.3] - 2026-07-01

### Added
- **Automation Engine "Pause" action + configurable Auto-Ack pre-send delay** — A new bounded (≤300s) in-process `action.delay` block lets any automation rule/branch pause between sequential actions (e.g. `message trigger → Pause → Send message`), composing with the existing multi-action-per-branch executor. The built-in Auto-Acknowledge (Meshtastic **and** MeshCore) also gains a dedicated configurable pre-send delay (default 0/immediate, capped at 120s) for the common "let the repeater settle before replying" case. (#3876)
- **MeshCore node position-history movement trails on the map** — MeshCore nodes now get the same per-node movement trail (polyline) the Meshtastic map has: a "Show Position History" toggle, a 1h–7d history-length slider, and a configurable retention window (default 7 days). Fed entirely by existing MeshCore GPS adverts and telemetry polls — no firmware changes required. (#3852)
- **MeshCore auto-acknowledge `{SCOPE}` token** — Auto-acknowledge message templates can now include `{SCOPE}` to surface the region/scope the triggering message arrived on (e.g. `EU`, `Berlin`). Resolves to `(unscoped)` for explicitly unscoped messages and `—` when no scope information is available. (#3865)

### Fixed
- **MeshCore: deleted contact resurrected on the next sync** — A removed contact that still lingered on the companion's saved-contact list (e.g. a room server that's gone from the network) was re-added on the very next `refreshContacts` sync/advert, so "Remove" appeared to do nothing. Deletion is now honestly reported (rows-affected, not unconditional success) and a removed key is tombstoned for 1h so re-syncs can't resurrect it — a genuine live advert from that key still clears the tombstone immediately. (#3878)
- **MeshCore: intermittent "Failed to load saved regions" banner** — The saved-regions and default-scope effects in the Channels view depended on the entire (non-memoized) `actions` object from `useMeshCore`, which is a fresh literal on every render — and the MeshCore page re-renders constantly from live mesh traffic. That re-fired the region/scope fetches on nearly every render, so any transient network hiccup on one of the redundant calls left a sticky red error banner. The effects now depend only on the specific stable callback each one calls. (#3881)
- **MeshCore Virtual Node: DM marked Failed despite delivery (no ACK returned)** — A direct message sent through a MeshCore companion connected via the Virtual Node was delivered, but its delivery ACK was never forwarded to the companion, so the companion retransmitted three times and finally marked it **Failed**. The Virtual Node bridge now puts the firmware's real ack CRC in the `Sent` response and forwards the matching `SendConfirmed` push to the originating companion, so the message is correctly marked delivered. (#3869)
- **MeshCore Virtual Node: incoming messages always shown as "direct"** — Received channel and direct messages were forwarded to a Virtual Node companion with a hardcoded "direct" path length, hiding the real hop count. The actual `path_len` is now forwarded so the companion shows the correct number of hops. *(The related "heard by N repeaters" count for **outgoing** channel messages remains MeshMonitor-UI-only — a channel send is an unacked flood and the companion protocol has no frame to carry a post-send relay tally; see #3871.)* (#3871)
- **MeshCore: "Direct Messages" tab/permission understated its scope** — The tab and the `messages` permission also gate the Node Details view, not just DMs, so both are relabeled "Node Details" / "Node Details & DM" to match the existing Meshtastic naming precedent. Display strings only — permission IDs and DB rows are unchanged. (#3867)
- **Duplicate WARN log spam from security/telemetry checks** — Low-entropy/duplicate-key detection logged its own WARN line in addition to each caller's contextual warning (2–3 duplicate lines per event on large meshes), and telemetry timestamp auto-correction logged at WARN for every affected field on every packet from a broken-clock node. The internal duplicate log was removed and the auto-correction log downgraded to DEBUG; behavior is unchanged. (#3864)
- **MeshCore: GPS position from a telemetry poll didn't update Contact Details** — A remote telemetry poll's GNSS fix (Cayenne-LPP type 136) was stored only as telemetry history rows, not to `meshcore_nodes.latitude`/`longitude`, so Contact Details kept showing the position from the last advert regardless of how recent the telemetry-reported fix was. Position is now persisted from the telemetry path too (mirroring the existing `batteryMv` persistence), with the same Null Island (0,0) guard. (#3862)
- **Traceroute "last traced" could show a negative age** — A node with its RTC set ahead of real time reports a future device `rxTime`, which the direct/TCP traceroute path stamped straight into the row's timestamp, producing ages like "-1676m ago". Ingest now clamps device time to server time, migration 109 repairs existing future-dated rows (idempotent, all three backends), and the displayed age is floored at 0. (#2768)
- **Sticky section-nav scrolled behind the fixed header** — `.section-nav` used `position: sticky; top: 0`, anchoring it at the very top of the viewport behind the 60px fixed app header on every configuration page. Now sticks at `top: var(--header-height)`, just below the header. (#3872)

## [4.12.2] - 2026-06-29

### Added
- **Scope/region control for MeshCore automations** — Both the legacy Automations tab and the Automation Engine can now target a specific MeshCore scope/region when sending, or **respond on the trigger message's scope**, so an automated reply stays on the region it arrived on. (#3833, #3834)
- **"Request from a node" Automation Engine action** — A single action can request telemetry, position, traceroute, node info, neighbor info, or an advert from a node, on both Meshtastic and MeshCore sources. (#3835, #3838)
- **Automation Engine live trace** — Each rule now has a live "view logs" trace that streams its evaluation and firing in real time, making it far easier to see why a rule did (or didn't) run. (#3836)
- **MeshCore Reply button on channel messages** — Received channel messages now have a Reply button that prefills the `@[Sender]:` mention and sends the reply on the originating message's scope. (#3851, #3855)
- **MeshCore scope/region shown on sent messages** — Outgoing MeshCore messages now display the scope/region badge they were sent on, matching the existing badge on received messages. (#3814, #3818)
- **Hardware models 132–140** — Bundled Meshtastic protobufs updated to v2.7.26, adding names for hardware models 132–140 so newer devices display correctly. (#3849)

### Fixed
- **MeshCore: re-discovered node showed "Unknown" until reload** — After deleting a contact and running Discover Repeaters, the node reappeared nameless until a manual page refresh (the discovery response carries no name, while the persisted node row still held it). The name is now backfilled from the persisted node row before the live update, the channel view reliably opens at the bottom (newest) on entry, and unscoped messages no longer render an empty scope badge. (#3810, #3817, #3858)
- **MeshCore: discovering an existing repeater wiped its name** — An active discovery re-added contacts already on the device with an empty name, erasing it; existing contacts are now left untouched. (#3858)
- **MeshCore: received-message scope/region (and `{ROUTE}`/`{SNR}`) blank on busy meshes** — The raw OTA bytes that carry a received message's relay path, SNR, and scope are handed from the `LogRxData` push to the message-receive event through an in-memory buffer that was a **single slot**. When two text packets were in flight, the second packet's `LogRxData` clobbered the first's buffer before its receive consumed it, so the first message lost its route/SNR and showed **no scope badge** — even though MeshMonitor had captured the bytes. The buffer is now a small **FIFO** matched to each receive by hop count, so concurrent packets no longer evict each other.
- **MeshCore: discovered repeater names populate without admin login** — Discovered repeaters are named via an ANON_REQ OWNER request, so names appear without logging into the repeater. (#3820, #3825)
- **MeshCore: remote status response cross-talk** — Remote status requests are now serialized, so overlapping requests no longer attach the wrong node's response. (#3815, #3821)
- **MeshCore: virtual-node DeviceInfo handshake** — The virtual node's DeviceInfo is pinned to companion protocol v1, fixing the companion app's "works once after restart" handshake abort. (#3705, #3828)
- **MeshCore: saved regions missing from scope resolution** — The saved-regions catalog is now included when resolving a scope name. (#3829, #3830)
- **Messages: request actions restored for unmessageable nodes** — Traceroute / telemetry / node-info actions stay available for nodes you can't DM. (#3831, #3832)
- **Messages: softened the "not in device DB" warning** when the key is actually known. (#3853, #3856)
- **Remote Node Status: "Errors" relabeled to "Error Events"** for clarity. (#3824)
- **Settings: auto-acknowledge save no longer sticks** when the stored regex is RE2-incompatible. (#3806, #3819)
- **MeshCore: message metadata readability on bright screens** improved. (#3811, #3812)
- **MeshCore: heardBy relay info persists** in the memory pool after a channel echo. (#3813, #3816)

### Dependencies
- Routine dependency updates: recharts 3.9.0, lucide-react 1.22.0, aedes 1.1.0, vite 8.1.0, puppeteer 25.2.1, @types/node 26.0.1, `actions/cache` v6, plus grouped production and development dependency bumps. (#3632, #3839–#3848)

## [4.12.1] - 2026-06-27

### Fixed
- **Startup crash upgrading to 4.12.0 (migration 103)** — On installs with MQTT channel permissions, migration 103 could fail with `UNIQUE constraint failed: channel_database_permissions.user_id, channel_database_permissions.channel_database_id` and crash the app on every start. When consolidating duplicate MQTT channels, the migration now deletes conflicting permission rows before reassigning them to the keeper channel (all three backends; MySQL uses a derived-table subselect). (#3804, #3805)

## [4.12.0] - 2026-06-26

### Added
- **MeshCore source heartbeat / auto-reconnect** — MeshCore sources now expose a user-configurable **Heartbeat** interval (seconds, 0 = off) in the source form, mirroring Meshtastic. When set, the Companion node is probed periodically and the source reconnects automatically with exponential backoff on repeated failure. (#3705)

### Fixed
- **MeshCore: source unusable after a manual disconnect** — Disconnecting a MeshCore source from the UI removed its manager from the registry, so every `/meshcore/*` route returned "No MeshCore manager for source" and the source could not be reconnected without a container restart. Disconnect now keeps the manager registered (tearing down only the device link), so reconnect works cleanly. (#3705)
- **MeshCore: undetected socket drops** — A socket/serial-level link drop left the manager stuck "connected", so the Virtual Node server served a stale identity and real sends silently failed with no recovery. The manager now detects backend disconnects and either auto-reconnects or cleanly marks the source disconnected. (#3705)
- **Position speed inflated ~3.6× (ground_speed unit)** — Meshtastic's `ground_speed` is **km/h** on the wire (the firmware writes it from TinyGPS++ `.kmph()`), not m/s as the protobuf comment claims. MeshMonitor was multiplying it by 3.6 as if m/s, so a node reporting `90` showed as 324 km/h in position-history popups, node popups, and telemetry. Speed is now displayed and stored as km/h. (#3797)
- **Analysis Map dropped cross-source neighbor links** — With multiple sources selected, `NeighborLinksLayer` resolved both endpoints of each edge using only the edge's own `sourceId`, so a link whose neighbor was positioned under a different selected source was silently dropped — showing an intersection instead of the union. Endpoint positions now fall back to the node's position on any selected source. (#3792)

## [4.11.3] - 2026-06-21

### Features

- **Dead Drop / Mailbox auto-responder — async "mesh voicemail" (#3538)**: A new fifth auto-responder `responseType: 'mailbox'` turns the connected radio into an asynchronous message store. A node DMs `msg <name> <text>` to leave a message for another node (by short name, long name, or `!nodeid`); the recipient retrieves it later with `inbox` (count + waiting senders), `inbox play` (release up to 5 oldest), `inbox play <name>`, `inbox delete <id>`, or `inbox clear` — the recipient need not be online when the message is sent. It reuses the existing auto-responder machinery (DM gating, per-source scoping) and is configured entirely through the Auto Responder UI, no scripts required. Messages are per-source, marked played only on delivery-success (so a dropped body DM resurfaces), and expired/played rows are purged by the periodic maintenance sweep (migration 095). See `docs/features/automation.md`.

- **MeshCore node favoriting — pin nodes to the top of the list (#3588)**: Any MeshCore node (Companion, Repeater, Room Server, …) can now be marked a favorite, pinning it to the top of the node list consistent with Meshtastic favorites. Because MeshCore firmware has no native favorite concept, the flag is stored server-side only and never pushed to the device (migration 094). Toggle it from the per-row star in the MeshCore Nodes view.

- **FEM LNA Mode configuration for LoRa (#3599)**: MeshMonitor now surfaces the `Config.LoRaConfig.fem_lna_mode` setting (`FEM_LNA_Mode`: Disabled / Enabled / Not Present, firmware ≥ v2.7.20) for hardware with an external Front-End Module LNA (e.g. certain RAK / amplified boards). The control appears on **both** the Device Configuration LoRa panel and the Remote Admin LoRa panel — each reads, displays, and writes the field. No protobuf bump was needed (already vendored at v2.7.25); proto3 elision is handled so the Disabled (0) default is never inflated.

- **MeshCore CLI bundled in the Docker image (#3587)**: The Docker image now ships the MeshCore CLI Python application (`meshcore-cli` / `meshcli`) alongside the existing Meshtastic Python CLI, so operators managing both Meshtastic and MeshCore devices have a complete toolkit in-container without separate installs.

### Bug Fixes

- **MeshCore neighbor query crashed on PostgreSQL/MySQL (int32 timestamp overflow) (#3602)**: `meshcore_neighbor_info.timestamp` / `.createdAt` were declared as 32-bit `INTEGER`/`INT`, but store millisecond-epoch values (`Date.now()`, e.g. `1781969045993`) that overflow the signed 32-bit max — so `getNeighbors` threw `value … is out of range for type integer (22003)` and the MeshCore neighbors API returned 500. Both columns are promoted to `BIGINT` on PostgreSQL and MySQL (SQLite's INTEGER is already 64-bit), matching the convention used by sibling meshcore tables (migration 096). A schema audit confirmed this was the lone offender.

- **`downlinkEnabled: false` (and `uplinkEnabled: false`) reverted to true after a container restart (#3594)**: proto3 elides boolean `false` on the wire, so on device reconnect `processChannelProtobuf()` decoded a user-disabled channel flag as `undefined`, and a `?? true` fallback inflated it back to `true` — silently overwriting the saved setting on restart. Both flags now default to `false` to match proto3 semantics (the user-save and UPDATE-preserve paths were already correct).

- **Position history dropped SNR for directly-heard (0-hop) nodes (#3590)**: A node heard directly showed its position fix with no SNR even though the packet carried it. The read path wasn't forwarding the per-fix `rxSnr`/hops columns, and the write path used a truthiness guard that discarded a legitimate **0 dB** SNR. SNR is now captured and shown in the position-history tooltip for direct hears, and the same 0 dB drop was fixed on the central `snr_local` telemetry path so any directly-heard packet updates the node's last-known SNR.

- **MeshCore auto-ack `{SNR}` / `{ROUTE}` tokens intermittently blank (#3589)**: The SNR and relay-path data for a MeshCore message arrives on a separate `LogRxData` push correlated to the text-message receive via a single-slot buffer. A room-post path leaked that buffer forward and a stale/mismatched buffer could attach the wrong packet's data, so the tokens rendered empty (or wrong) with no pattern. Buffer consumption is now guarded by freshness + `pathLen` correlation and consumed exactly once, so the tokens populate reliably when the data is present and degrade cleanly when it isn't.

- **macOS x64 (Intel) desktop app crashed on launch — `re2.node` bundled as arm64 (#3603)**: `re2` fetches prebuilt binaries via `install-artifact-from-github`, which reads `process.arch` (always `arm64` on the `macos-14` CI runner) and ignored the `npm_config_arch=x64` vars that steer the other native deps — so the x64 DMG shipped an arm64 `re2.node` and failed with `ERR_DLOPEN_FAILED` on Intel Macs. The desktop build now deletes the wrong binary and rebuilds `re2` from source with `clang -arch x86_64`, producing a genuine x86_64 Mach-O (verified in CI), and backfills the missing arch flags into the CI workflow.

- **Mesh request endpoints return 503 (not a generic 500) when the node is disconnected (#3596)**: `/api/traceroute`, `/api/position/request`, `/api/nodeinfo/request`, `/api/neighborinfo/request`, and `/api/telemetry/request` previously re-emitted a `"Not connected to Meshtastic node"` failure as an opaque `500 { error: 'Failed to send …' }`, so the UI couldn't tell the user what was wrong. They now return **503** with the v1-API error shape (`{ success: false, error: 'Service Unavailable', message: 'Not connected to Meshtastic node' }`), and the `api.ts` callers surface the specific `message`.

## [4.11.2] - 2026-06-20

### Bug Fixes

- **Startup crash loop after upgrading to 4.11.1 with an existing Auto-Acknowledge config (PostgreSQL/MySQL)**: Migration 093 (the Auto-Acknowledge 2×2 matrix backfill, new in 4.11.1) inserted `settings` rows without the table's NOT NULL `createdAt`/`updatedAt` columns. On PostgreSQL/MySQL this aborted the migration with a `null value in column "createdAt" … violates not-null constraint` error, failing database initialization on boot — a restart loop. On SQLite the `INSERT OR IGNORE` silently swallowed the violation, so the matrix settings were never actually written. The migration now supplies both timestamps (and a regression test runs it against a real settings table). Affected instances recover automatically on upgrade: the migration had not been marked complete, so it re-runs and succeeds, correctly migrating the auto-ack settings.

## [4.11.1] - 2026-06-20

### Features

- **Device notifications surfaced as toasts + firmware 2.8 favorite/ignore cap handling (#3548)**: MeshMonitor now shows `ClientNotification` messages the connected node emits about its own operation — duplicate-key security warnings, invalid-config errors, duty-cycle limits, and more — as top-right toasts. These were always sent by the node but previously decoded and dropped. A server-side policy (`clientNotificationPolicy.ts`) suppresses the routine recurring ones (e.g. the power-saving "sleeping for N interval" message) and dedupes identical messages to at most once per minute per source, so the feed stays useful rather than noisy. On firmware **2.8**, when a Set Favorite / Ignore is refused because the device's protected-node list is full, MeshMonitor reverts its optimistic star/ignore toggle to match the device and surfaces the refusal (this warning is only emitted for the locally-connected node, not remote-admin targets). No protobuf changes were needed — the 2.8 NodeDB warm-tier restructure and the `snr_q4` on-disk field do not affect the over-the-air wire MeshMonitor reads (SNR stays a `float` in dB; a regression test guards this). See `docs/internal/dev-notes/MT28_NODEDB_SUPPORT_PLAN.md`.

- **Auto-Acknowledge 2×2 matrix — message type × hop distance (discussion #3564)**: Auto-Acknowledge previously tangled two concepts — its "Direct" toggles actually meant *0 hops* (not direct messages), tapback/reply were keyed only on hop distance (shared across channel & DM), and a single global "Respond via DM" applied everywhere. It's now a clean **{Channel, Direct} × {0-hop, Multi-hop}** matrix: each of the four cells independently configures **Message** (reply), **Tapback** (emoji reaction), and **Respond via DM**. "Respond via DM" applies to the reply only (tapback-via-DM is unreliable) and is disabled until Message is enabled; for Direct cells, replies are inherently DMs. Existing configurations are migrated automatically (migration 093) so behavior is preserved on upgrade. MeshCore auto-ack is unchanged.

- **MeshCore node-type icons & filter on the source map (#3546, #3576)**: The per-source MeshCore map now renders role-based marker glyphs by advert type — Repeater (tower), Room Server (server rack), Sensor (broadcast), Companion (person) — instead of the generic "MC" badge (kept as the fallback for standard/unknown nodes). The Map Features panel gains a **Node Types** filter (per-category checkboxes, persisted) to show/hide markers by role, and the legend gains a matching **Node Types** section when shown. This brings the MeshCore source map to parity with the Map Analysis workspace. The shared map legend opts into the new section via a `showNodeTypes` prop, so the Meshtastic maps are unchanged.

## [4.11.0] - 2026-06-19

### Features

- **MeshCore virtual node — connect the MeshCore app over WiFi (#3535, #3540)**: A MeshCore device that MeshMonitor already manages can now be exposed as a **virtual node** that the MeshCore mobile app connects to over local WiFi/TCP, without a direct BLE or serial pairing. MeshMonitor holds the single physical connection and synthesizes the companion wire protocol for each app client — reads (contacts, channels, battery, incoming messages) are served from MeshMonitor's mirrored state and sends (`SendTxtMsg` / `SendChannelTxtMsg`) are forwarded to the real node. This is the MeshCore counterpart to the existing Meshtastic Virtual Node Server and is configured the same way: per source in the Dashboard (**Edit Source → Virtual Node → Enable**, default TCP port **5000**, must be unique per source). Config-mutating admin commands are blocked by default (opt in via **Allow admin commands**); private-key export is always blocked. Disabled by default. See [Virtual Node Server → MeshCore Virtual Node](configuration/virtual-node.md). Design notes: `docs/internal/dev-notes/MESHCORE_VIRTUAL_NODE_DESIGN.md`.

- **MeshCore: define a contact's forwarding path by repeater name (#3550)**: Manually defining a MeshCore contact's forwarding path is now a first-class, on-by-default feature with a name-aware editor. The **Define Path…** modal on a contact builds the route by picking repeaters / room servers **by name** (an ordered list with ↑/↓/✕), pre-fills from the existing path resolving each hop back to a name, and keeps a raw-hex byte fallback for repeaters not yet known. This replaces the old raw comma-separated-hex editor that was hidden behind the off-by-default `meshcoreAdvancedPathEdit` toggle (the toggle and its setting key are removed); path editing is now gated only by `nodes:write` on a Companion device.

- **MeshCore node-type icons + map filtering (#3546, #3563)**: Map markers now carry role-based glyphs so operators can tell infrastructure from end-user nodes at a glance — repeater (tower), room server (server-rack), sensor (broadcast), and companion/standard (person). MeshCore nodes are classified by advert type; Meshtastic `ROUTER` folds into repeater. A new **Node Types** filter (toolbar popover of per-type checkboxes, persisted) hides toggled-off categories, and the map legend gains a Node Types section. The MeshCore `advType` is now exposed on `/api/sources/:id/nodes` so it flows through the unified-node merge.

- **Per-node "Hide from Map" toggle (#3549, #3565)**: A new per-node `hideFromMap` flag suppresses a node's marker on every map surface (source map, dashboard map, Map Analysis, and embed maps) while leaving the node fully visible in node lists, the packet monitor, DMs, and everywhere else. Distinct from the ignore flag (hides nearly everywhere) and the position override (relocates the marker) — intended for nodes with spoofed or unreliable GPS heard RF-only from a distant mesh. Toggle it from the node actions menu (**Hide from Map** / **Show on Map**); it's a display-only flag (no device sync) and survives incoming packets (migration 092).

- **Telemetry time-range selector in Node Details (#3530)**: The Node Details telemetry graphs were locked to the global `telemetryVisualizationHours` window (24h by default), so older history couldn't be viewed there. They now expose the same 15m–7d range buttons as the Device Info page, seeded from the global default and persisted (shared with Device Info), so you can widen to 7d to see longer history on any selected node.

- **Node list export — CSV / HTML (#3499)**: The Nodes tab sidebar gains a compact **⬇ export** button (in the filter/sort row) with a **CSV** / **HTML** dropdown. Export respects the current view — the same filters (search, security, channel, incomplete, remote-admin) and favorites-first sort order shown in the list — and runs entirely client-side. Columns: Long Name, Short Name, Node ID, Hardware, Role, Firmware, Hops Away, SNR (dB), RSSI (dBm), Battery (%), Voltage (V), Channel, Latitude, Longitude, Last Heard. Values are the node's current state (not historical averages), so the columns are labelled accordingly. CSV is RFC 4180 with a UTF-8 BOM for Excel; HTML is a standalone, printable table. Useful for mesh upgrade planning.

- **Position history: a marker at every fix, points-only mode, and a hover tooltip (#3492, #3494)**: The position-history map layer now renders a circle at **every** heard position — previously a fix only showed a marker when its packet carried heading data (otherwise the line connected invisible vertices). The heading triangle is still drawn on top when heading is present. A new **Points only (no line)** toggle in Map Features hides the connecting line (persisted per user). Each fix now has a **hover tooltip** showing the timestamp, hop count, and — only when the fix was heard directly (0 hops) — the SNR. SNR and hop metadata are captured per position fix going forward (telemetry migration 089); fixes received before upgrading show the timestamp only.

- **Native OIDC group → role mapping (#3485)**: When using OIDC directly (no reverse proxy), MeshMonitor can now map identity-provider groups to roles via three new env vars: `OIDC_GROUPS_CLAIM` (default `groups`, supports dot notation like `realm_access.roles` for Keycloak), `OIDC_ADMIN_GROUPS` (comma-separated groups granted admin), and `OIDC_ALLOWED_GROUPS` (groups allowed to log in; empty = all). When `OIDC_ADMIN_GROUPS` is set, admin status tracks group membership on every login (promote and demote) and the IdP becomes authoritative; when unset, the existing first-login bootstrap + manual-promotion behaviour is preserved. `OIDC_ALLOWED_GROUPS` gates login (admins always pass). Group changes apply on next login. The dot-notation claim traversal and group normalization are shared with proxy auth (`src/server/auth/claims.ts`). No schema changes.

- **Newer AirQualityMetrics telemetry fields wired up (#3507, #3517)**: Several newer air-quality fields were decoded by firmware but never graphed or labelled in MeshMonitor — `particles_40um`, `pm40_standard`, `particles_tps`, the formaldehyde sensor trio, and the PM-sensor extras (`pm_temperature` / `pm_humidity` / `voc_idx` / `nox_idx`). These now have canonical units and frontend labels/colors, so both serial and MQTT ingest store and graph them (including the underscore-before-digit `particles_40um`). No DB migration needed.

- **UI tweaks + map unification pass (#3557, #3561)**: A batch of usability refinements — the sidebar "Messages" nav item is renamed **Node Details**; unified-map node-popup source rows are now clickable (Meshtastic rows jump to that source's Node Details focused on the node, MeshCore rows switch source); a pinned sidebar now loads expanded instead of collapsed; the News/Changelog popup drops the "Don't show again" checkbox (closing dismisses the shown items, the News icon re-opens the feed); and tile-selector + legend toggles plus GeoJSON layer toggles are unified across the Global/Dashboard and MeshCore maps with shared persistence. Also clarifies the Auto Time Sync description (the server pushes its time to the node).

### Bug Fixes

- **Offline nodes kept appearing "recently heard" from replayed packets (#3569)**: A node powered off for weeks could keep showing recent activity and a fresh Last Heard time. The cause was a replayed frame — typically a retained MQTT telemetry message, or an MQTT→LoRa bridge re-injecting an offline node's cached reading onto the mesh with a new packet id (identical payload, so packet-id dedup never caught it). Every attributed packet otherwise stamped `lastHeard = now`, resurrecting the dead node on each replay. A new replay guard (`src/server/utils/replayGuard.ts`) detects a stale frame by its own origin timestamp (`rx_time` ≥ 2020 but more than 6h in the past) and omits the `lastHeard` refresh, so the node-upsert merge preserves the node's existing value instead of advancing it. Applied across the device packet/NodeInfo paths and the MQTT NODEINFO/POSITION/TELEMETRY/traceroute/neighbor/paxcounter/store-forward refreshes. Conservative by design: absent or boot-relative clocks (`rx_time` < 2020) and ordinary skew/jitter fall through to normal "stamp now" behavior.

- **Traceroute History mixed in rows from every source (#3566)**: The Traceroute History modal called the history endpoint without a `sourceId`, so the backend ran unscoped and merged rows from every source — viewing a radio/TCP source mixed in MQTT broker/bridge sources, which record many flood-relayed copies of the same reply. History is now scoped to the active source.

- **Map "Show Neighbor Info" disagreed with the Map Analysis Neighbors view (#3560)**: The live source map and the Map Analysis page drew different neighbor links from the same `neighbor_info` table because they applied different freshness filters. The two views are now aligned.

- **Per-node position override ignored on the multi-source dashboard map (#3551, #3559)**: The dashboard map fetches nodes via `GET /api/sources/:id/nodes`, whose raw DB rows never passed through `enhanceNodeForClient`, so the per-node position override was never applied — the map kept rendering the raw (potentially spoofed) GPS position. The override is now applied on that endpoint.

- **SaveBar only saved the active section (#3552, #3558)**: Editing multiple sections of a config group before clicking Save persisted just one; the others appeared to silently revert. Sections can now share a "group" that is saved and dismissed together by a single **Save All** action.

- **MeshCore DM contact list nearly empty while node/map view was full (#3554)**: The DM contact list was sourced only from the live in-memory `get_contacts` map, which a flaky or slow companion could leave nearly empty (and which is deliberately not wiped on an empty read). The in-memory contacts are now seeded from the durable per-source DB rows on connect, so the DM page matches the node/map view.

- **MeshCore node list intermittently collapsed to a single node**: With multiple MeshCore sources, one source's node list could show just the local node even though the device had (and the DB persisted) dozens of contacts. Two causes: `refreshContacts()` cleared the in-memory contact map on *any* successful `get_contacts` response — including a transient empty read on a busy companion — and `getAllNodes()` served only that volatile in-memory map. The node list (`GET /api/sources/:id/meshcore/nodes`, dashboard map, source summaries) now merges the durable per-source `meshcore_nodes` rows with the live in-memory contacts, and an empty `get_contacts` response no longer wipes the known list. New per-source repo read `getNodesBySource(sourceId)`.

- **Link previews failed to load on MeshCore (and on the first messages page visited)**: `fetchLinkPreview()` used a dynamic `import('../services/api')`, whose Vite preload computed the lazy chunk's URL without the runtime `BASE_URL` prefix (`/assets/…` instead of `/meshmonitor/assets/…`). That 404'd and threw "Unable to preload CSS" on any page where the chunk wasn't already loaded, silently returning `null` so no preview card rendered — most visibly on the MeshCore channel/room/DM views. The api service is now imported statically (it was already in the main bundle and has no circular dependency), removing the fragile dynamic import.

- **User-supplied regexes hardened against ReDoS (#3543, #3544)**: All user/admin-supplied regular expressions are now compiled with RE2, a linear-time engine immune to catastrophic backtracking, replacing the previous heuristic length/nesting guards. Resolves four CodeQL `js/regex-injection` alerts.

- **NodeInfo could overwrite high-precision positions with lower-precision ones (#3513, #3516)**: Meshtastic firmware grid-snaps positions embedded in NodeInfo broadcasts to the channel's `positionPrecision`. MeshMonitor was unconditionally overwriting the stored lat/lon from every NodeInfo arrival, silently degrading accurate stored positions over time. A precision-downgrade guard now only updates the position when the incoming fix is at least as precise.

- **Auto-ping ACKs misattributed / duplicate sends (#3522)**: Auto-ping responses could arrive out of order or fail even when the target was reachable. A `want_ack` DM produces two Routing packets with the same `request_id` (an implicit transmit-ACK from our own node, then the real delivery ACK); ACKs are now matched by destination node, and a duplicate-send race is closed.

- **Node upsert could clobber learned name/MAC/hwModel with blanks (#3505, #3512)**: The upsert merge guard treated `''` and `0` as "provided", so a caller passing a blank name or `hwModel 0` could overwrite a stored value — the durable, per-column form of the MQTT-nameless-nodes fix (#3456).

- **MeshCore `upsertNode` overwrote stored data with nulls (#3504, #3510)**: The update branch spread the incoming node over the row, so fields a caller didn't observe this time (passed as `null`) silently wiped persisted values. It now merges against the existing row.

- **Serial telemetry ingest unified onto the shared digit-aware normalizer (#3506, #3514)**: The serial path read each metric by a hand-maintained camelCase name with per-field fallbacks bolted on to survive the protobuf.js underscore-before-digit quirk. It now uses the same canonical normalizer as the other transports, so new underscore-before-digit fields are picked up automatically.

- **Traffic Management / Status Message firmware gating corrected (#3491, #3493)**: Traffic Management saves appeared to succeed but never persisted, because the firmware set-config handler is develop-only and absent from all releases through 2.7.25. Support is now gated on the firmware versions that actually implement these modules.

- **Battery-alert monitored-node selection stuck with stale IDs (#3486, #3487)**: The source-scoped picker could retain invisible selections saved under a different source or for nodes that no longer exist, so "Deselect all" could never clear them. Stale IDs are now reconciled and select/deselect operate per source.

- **Docker entrypoint integrity check for a 0-byte server bundle (#3542)**: A corrupt or incomplete image pull could leave `dist/server/server.js` empty, causing a silent crash-loop with no actionable message. The entrypoint now fails loudly before handing off to supervisord.

- **System-backup download hardened (#3524, #3529)**: The handler now uses an async existence check instead of the event-loop-blocking `fs.existsSync`, and guards the archiver error/catch paths with `res.headersSent`.

- **Mobile map Features panel blocked the sidebar Connect button (#3536)**: On mobile portrait the map Features panel painted above the slide-in Sources drawer, covering the Connect button. Its z-index now yields to the drawer when the sidebar is open.

### Documentation

- **MeshCore virtual node guide**: The [Virtual Node Server](configuration/virtual-node.md) page now documents both variants — the existing Meshtastic Virtual Node Server and the new MeshCore virtual node (default port 5000, per-source enablement, admin-command safety, and MeshCore app setup).

- **Security pages restored to the public site (#3534)**: The Duplicate-Keys and Low-Entropy-Keys security advisory pages were restored to the documentation site.

- **SSO docs corrected and expanded (#3485)**: Documented `DISABLE_LOCAL_AUTH` in the SSO guide (it was missing) and corrected the inaccurate claim that local auth "remains available via API" when disabled — the login endpoint returns `403` unconditionally with no bypass. Added a Group → Role Mapping section with Keycloak/Authentik examples and noted the proxy-auth group vars.

## [4.10.4] - 2026-06-15

### Bug Fixes

- **MQTT bridge DNS thrashing**: Sites with an MQTT bridge configured saw dozens of DNS requests per minute resolving the broker hostname. In the default `per_gateway` forwarding mode the publisher pool opens one upstream connection *per relayed gateway*, and Node.js does no in-process DNS caching — so every (re)connect across all those connections re-resolved the broker name. Two fixes: (1) a shared in-process DNS cache (`cachingDnsLookup.ts`) is now passed to every upstream MQTT socket, collapsing resolutions to ~one per host per 30s regardless of connection churn (the hostname stays on the socket, so TLS SNI/cert validation is unaffected); (2) the reconnect backoff now only resets after a connection has stayed up for 30s, instead of on every `connect` — previously a flapping connection (e.g. a clientId collision with a gateway that also runs its own MQTT uplink) kept the shared backoff pinned at the 1s minimum, driving a relentless reconnect/DNS storm. The backoff now climbs 1s→60s while flapping and the storm throttles itself.
- **Air-quality particle counts never collected or graphed**: Telemetry from an air-quality sensor reported particle counts (`particles_03um` … `particles_100um`) but they never appeared in the telemetry graphs. protobuf.js only camelCases an underscore followed by a *letter*, so these underscore-before-digit fields stayed snake_case on the decoded message; the serial/direct ingestion path read them as `particles03um` (camelCase) → `undefined` → the values were silently dropped before they reached the database. The PM (`pm10Standard`) and CO₂ (`co2Temperature`) fields were unaffected because their underscores precede letters. Ingestion now reads the snake_case form the decoder actually produces (with the camelCase as a fallback), so all six particle bins are stored under their canonical types and graphed. The same quirk affected `EnvironmentMetrics` `rainfall_1h` / `rainfall_24h`, which are fixed alongside.
- **Timed Events fired across all sources (#3479)**: A Timer Trigger configured for one source was being scheduled and fired on every source. The per-fire result write saved that source's trigger list to the un-namespaced global settings key, which then bled into other sources via the settings GET-merge. Timer-trigger result writes are now source-scoped, so a timed event only runs on the source it was configured for.
- **Saving Traffic Management / Status Message config failed (#3464)**: After these modules became editable in 4.10.3, saving either returned HTTP 400 `Invalid module type: trafficmanagement` / `statusmessage`. The generic module-config save route validated against a hardcoded allow-list that was never updated to include the two new module types (the protobuf encoder already supported them). Both are now accepted.
- **Auto Favorites wrongly reported firmware as unsupported (#3482)**: Auto Favorites could warn "Firmware 2.7.24 does not support favorites (requires >= 2.7.0)" on firmware that clearly qualifies. A support check that ran before the firmware version was known cached `false` and stuck across reconnects. The cache is now keyed by the firmware version it was computed from and never caches the unknown-firmware case.
- **MeshCore Share Contact failed silently (#3481)**: Share Contact on a MeshCore TCP Companion source could do nothing with no actionable error (or hang ~30s). The real failure reason now reaches the user (e.g. firmware that doesn't support the share command) via a structured result, with a faster 10s timeout instead of a silent 30s hang.
- **Delivered icon missing on own replies in Firefox on Android (#3477)**: On narrow screens the sent/delivered status icon next to your own messages could disappear in Firefox for Android, because the message content claimed the full row width and collapsed the status column. A CSS flex-sizing fix keeps the icon visible; desktop was unaffected.

## [4.10.3] - 2026-06-14

### Features

- **Bridged-node detection disables OTA firmware update**: MeshMonitor now detects when a Meshtastic source is a *bridged* node — a serial/BLE-only radio (e.g. an nRF52-class board with no native IP transport) fronted by a TCP proxy such as `meshtasticd` or `mesh-bridge`. The connected node's `DeviceMetadata` capability flags (`hasWifi` / `hasEthernet`) are now captured for the local node and exposed via the poll API as `deviceMetadata.isBridged`. When both are absent, the node physically cannot serve an OTA HTTP endpoint, so the **Firmware Update** UI is disabled with an explanatory notice ("update it directly via USB instead") and the `POST /api/firmware/update` route rejects the attempt server-side as a defence-in-depth guard. Detection is inert until DeviceMetadata arrives (unknown capabilities are never treated as bridged), so native WiFi/Ethernet nodes are unaffected.
- **Bridged-node advisories on MQTT and Network configuration**: Building on bridged-node detection, the Device Configuration UI now guides operators on the two other feature areas that depend on a node's own IP stack. The **MQTT** section shows a recommendation to enable **MQTT Client Proxy** and link the source to an MQTT broker — a bridged node has no direct internet connection, so direct MQTT won't connect, but MeshMonitor can relay it on the node's behalf via the client proxy. The **Network** section (WiFi, Ethernet, NTP, syslog, static IP) shows a notice that those settings are inert on a bridged node since it has no native WiFi/Ethernet hardware (time sync still works over the mesh/connection). `/api/config/current` now includes an `isBridged` flag for the queried source. Mesh/radio features (channels, telemetry, position, traceroute, neighbor info, remote admin, PKI, reboot/shutdown, remote hardware, store-and-forward) are unaffected and keep working over the bridge.

### Bug Fixes

- **MeshCore auto-ack `{SNR}` always blank**: The `{SNR}` macro in MeshCore auto-acknowledge / auto-responder reply templates always rendered as `—`. The RX SNR only arrives on the firmware's `LogRxData` event (not on the contact/channel message-recv event), and while the relay-hash path was buffered across the two events for `{ROUTE}`, the SNR was dropped — the message events hard-coded `snr: undefined`. The SNR is now buffered alongside the path and carried onto `contact_message` / `channel_message` events, so `{SNR}` resolves whenever `{ROUTE}` does.
- **MeshCore device name stripped parentheses and emoji on save (#3450)**: Editing a MeshCore companion's **Device Name** (Source → Configuration) silently deleted parentheses, emoji, and other Unicode the moment you pressed Save, because the name sanitizer used an `[a-zA-Z0-9\s\-_]` allow-list. It now drops only control characters (which would break the line-based repeater serial CLI) and preserves printable Unicode, capping the result to the device's 32-byte name field on a character boundary (so a multi-byte emoji is never split).
- **MQTT nodes appeared nameless (#3456)**: NodeInfo received over MQTT was decoded and saved correctly, then immediately clobbered — the routine "last heard" refresh that runs on every MQTT position, text, and telemetry packet was upserting the node with empty long/short names and a zero hardware model, overwriting the saved values. Since nodes broadcast NodeInfo only every few hours but send position/telemetry constantly, MQTT-sourced nodes appeared nameless almost all the time. The refresh upserts now leave the name and hardware-model fields untouched, so NodeInfo persists.
- **Traffic Management / Status Message shown "Unsupported" on capable firmware (#3457)**: Device Configuration inferred module support from the presence of a decoded module-config sub-message, but Proto3 omits a sub-message whose every field is default — so a node that had never configured a supported module looked unsupported. Version 4.10.3 switched to firmware-version gates. **Compatibility correction:** later released-source verification established that Status Message requires 2.7.20+, while Traffic Management is absent from released 2.7.x firmware and requires 2.8.0+; current releases use those corrected thresholds.
- **Local-node module config refreshes were discarded (#3460)**: Explicit local module-config refreshes (`requestModuleConfig` / `requestAllModuleConfigs` / "Refresh") were logged and then dropped because the response handler was wrapped entirely in a remote-node-only branch — only the initial config-download stream ever populated the local node's module config. Local responses (including the all-default Proto3-empty case) are now stored. Discovered while fixing the Traffic Management detection above.
- **Phantom channel swaps when two channels share a PSK and name (#3453)**: When two channels had the same PSK and the same name, channel-move detection produced a bogus bidirectional "swap" on every config sync, which repeatedly re-migrated messages and progressively scrambled which channel each message was attributed to. Ambiguous `(psk, name)` pairs are now skipped during matching, leaving messages in place (genuine single moves and genuine swaps with unique identities still migrate correctly).
- **LoRa Transmit Power help text clarified (#3459)**: The Transmit Power field's help text now explains that a value of `0` uses the hardware's default maximum safe power and that negative values are permitted (the field is signed) but only meaningful on radios that support reduced output power, e.g. SX126x — firmware does not clamp the lower bound, so behavior for negatives is radio-dependent. No input constraints were added; MeshMonitor continues to accept negative values.

## [4.10.2] - 2026-06-14

### Features

- **User-script dependencies (Python/Node packages)**: Auto Responder / trigger scripts can now use third-party packages. Drop a `requirements.txt` (Python) and/or `package.json` (Node) into the scripts directory (`$DATA_DIR/scripts`) and click **Install / Update dependencies** in the script-management panel (admin / `settings:write`). Packages install into `python_packages/` (pip `--target`) and `node_modules/` next to the scripts on the persisted volume — so they survive restarts — and are exposed to running scripts via `PYTHONPATH` / `NODE_PATH` across every script path (Auto Responder, geofence/timer triggers, the script test endpoint, and MeshCore). Python installs are wheel-only by default so the slim Alpine/musl image needs no compiler; set `SCRIPT_DEPS_ALLOW_SOURCE_BUILD=true` to permit source builds. The installer reuses the same interpreters that run the scripts (ABI-matched) and is isolated from the bundled Apprise venv. Installing third-party packages runs external code and needs network access, so it's admin-gated.

- **Traffic Management telemetry surfaced in graphs**: MeshMonitor ingests and stores the module's `TrafficManagementStats` counters (packets inspected, position-dedup drops, NodeInfo cache hits, rate-limit drops, unknown-packet drops, hop-exhausted packets, router hops preserved). Those seven counters now render as labelled, integer-valued series in a node's telemetry graphs under a shared **"Traffic Mgmt:"** label group (previously they were stored but shown with raw field names). **Compatibility correction:** released 2.7.x firmware does not contain Traffic Management; the module requires firmware 2.8.0+.

- **PKI direct-message decryption across sources (#3441)**: MeshMonitor can now decrypt PKI-encrypted Meshtastic direct messages server-side so they surface in the unified Messages view — the cross-source DM aggregation case. Opt in per source under **Configuration → PKI Direct Message Decryption** (gated by the per-source `configuration` permission); when enabled, MeshMonitor extracts that source's local-node X25519 private key from the device and stores it **encrypted at rest** (AES-256-GCM via a `SESSION_SECRET`-derived key, same envelope/threat-model as MeshCore admin credentials). An incoming PKI DM is decrypted using the **destination** node's stored key regardless of which source received it — so a DM relayed still-encrypted through an MQTT bridge/broker, addressed to one of your connected nodes, gets decoded and shown. The decryption is byte-exact to the firmware scheme (X25519 → SHA-256 → AES-256-CCM). Disabling a source forgets its stored key immediately. Decrypted DMs carry the receiving source's `sourceId`, so the unified feed's existing per-source `messages:read` gate applies. A **global master switch** under **Settings → Security** (off by default) gates the whole feature instance-wide — turning it off forgets every stored key and disables the per-source toggles. Requires `SESSION_SECRET` to be configured (the UI warns and refuses to persist keys otherwise; the desktop builds set a stable one automatically). Documented at [meshmonitor.org → PKI Direct Message Decryption](https://meshmonitor.org/features/pki-dm-decryption). Re-delivery to mobile clients (virtual node) is intentionally out of scope.

- **Map Features: "Maximum age" slider (#3322)**: The Map Features panel on both the per-source map and the global/unified map gains a **Maximum age** slider. It ranges from 1 hour up to the configured node maximum age (Settings) and defaults to that maximum, so existing behavior is unchanged until you move it. Dragging it down hides stale **node markers, traceroutes, and route segments** in real time (favorites remain pinned). The value is saved per user alongside the other map preferences (migration 087) and shared between both maps.
- **Helm chart: Gateway API HTTPRoute (#3432)**: The Helm chart can now provision a Gateway API `HTTPRoute` as a modern alternative to ingress, gated behind `httpRoute.enabled` (default `false`). Set `parentRefs` (and optionally `hostnames`); the chart routes the matched traffic to the MeshMonitor service automatically, with `matches`, `filters`, and `additionalRules` available for advanced setups and `apiVersion` overridable for older Gateway API CRDs.
- **Helm chart repository (#3431)**: MeshMonitor now publishes a proper Helm repository at `https://meshmonitor.org/charts`, so you can install without cloning the repo — `helm repo add meshmonitor https://meshmonitor.org/charts && helm install meshmonitor meshmonitor/meshmonitor`. The chart is packaged and indexed by `scripts/build-helm-repo.sh` during the docs deploy and served from the existing docs site (no separate `gh-pages` branch). The repository tracks the latest released chart; older versions remain installable from a checkout at the matching tag.
- **MeshCore messages in the Unified Messages feed (#3442)**: MeshCore channel and direct messages now appear in the cross-source **Unified Messages** view alongside Meshtastic traffic, with a small **MeshCore** badge on the source tag so the protocol is obvious at a glance. MeshCore channels already showed in the unified channel picker (they share the channels table); selecting one now actually returns its messages. Identity maps onto the unified shape via the sender's parsed name / public key (MeshCore has no nodeNum or mesh packet id), and access honours the same per-source `messages` / `channel_N` read permissions.

### Bug Fixes

- **Couldn't remove a MeshCore contact with a malformed/short public key (#3443)**: When a MeshCore node landed in the database with a truncated or malformed public key (e.g. a room server that showed up as two entries), clicking **Remove** failed with "Invalid public key — must be 64-char hex" and the row was stuck forever. The `DELETE …/meshcore/contacts/:publicKey` route no longer applies the 64-char-hex format guard (that check still protects the routes that *transmit* a key to the device), and when the device-side `remove_contact` can't match the key (a ghost/truncated row, or the source is disconnected) the route now falls back to forgetting the row locally — so stale/malformed contacts can always be cleaned up from MeshMonitor.
- **MeshCore channels were capped at ~50 messages total across all channels (#3442)**: The MeshCore message API only ever served a single global recent-tail (the snapshot hard-capped at 50, shared across every channel **and** direct messages), so a busy channel — or a burst of DMs — pushed other channels' history out of the visible window and quiet channels looked empty. Each MeshCore channel now fetches its **own** backlog from a dedicated per-channel endpoint (`GET …/meshcore/messages/channel/:idx`), independent of the shared pool, and merges live socket updates on top. The per-channel message count badge reflects the real backlog for the open channel.
- **Auto Welcome DMs failed on first contact after a nodeDB reset (#3439)**: When many nodes came online at once (e.g. after a nodeDB reset), Auto Welcome DMs failed with a red ✗ — the welcome was transmitted while the target's radio was still finishing its own startup TX burst and not yet receive-ready, and with no retry (`maxAttempts=1`) that was a permanent failure. Auto Welcome now waits a configurable **pre-send delay** (new per-source setting `autoWelcomeDelay`, default 30s, range 0–120, in the Auto Welcome settings) after first hearing a node before sending its welcome, letting the node settle into receive mode. The send is scheduled non-blocking (it no longer stalls packet processing), the de-dup lock is held across the wait, and the welcome is skipped if the node is welcomed during the delay.
- **Telemetry graphs reshuffled on every update (#3436)**: The Local Node Telemetry graphs on a node's Info screen rendered in the telemetry-grouping order, which changed on almost every update — so a graph you were watching kept jumping around. They now use a stable, deterministic order: favorited metrics first, then alphabetical by label. New metrics (once data becomes available) slot into their alphabetical position instead of appearing at random.

## [4.10.1] - 2026-06-11

### Features

- **Automated Remote Favorites Management (#2608)**: A new **Automatic Favorites Management** section on a node's Remote Admin page keeps the favorites list up to date on remote infrastructure nodes — preserving Meshtastic's zero-hop cost between favorited routers as the mesh changes, without site visits or blind CLI spamming. Per target, MeshMonitor discovers the node's direct neighbors from its **NeighborInfo** broadcasts and/or from **traceroutes that pass through it**, filters them to a configurable set of eligible roles (default Router / Router Late / Client Base), and sends `set-favorite` admin commands on a schedule (default every 24h), capped per cycle for newly-discovered (default 1) and re-asserted (default 1) favorites. Favorite commands are **confirmed**: MeshMonitor captures the firmware's routing ACK and surfaces the result per favorite (confirmed / no-ack / rejected) on both the automatic ledger and the manual **Set/Remove Favorite** buttons — and the re-favorite pass prioritizes un-confirmed assignments to recover any whose command was dropped. A **Maximum neighbor age** setting (default 24h) reuses an on-file NeighborInfo record instead of re-requesting one when it's recent enough, saving airtime. (Migrations 084–086.)
- **Guided firmware half-flash recovery (#3413)**: A guided recovery flow for a device left in a half-flashed state, with an online connectivity check before recovery is attempted.
- **Disable link previews (privacy)** (#3416): A global **Settings → Link Previews** toggle ("Show link previews") controls whether MeshMonitor fetches and renders OpenGraph preview cards for URLs in messages. When off, no outbound request is ever made to a link target — URLs still render as clickable text. The toggle is enforced at three layers: the `/api/link-preview` endpoint refuses to fetch (403), the `LinkPreview` component renders nothing and skips the request, and operators can hard-disable instance-wide via the `LINK_PREVIEWS_ENABLED=false` environment variable (which overrides the UI). Previews (and the toggle) now apply consistently across **all** message surfaces — Meshtastic and MQTT channels & DMs, the Unified messaging view, and MeshCore channels & DMs. Defaults to enabled, preserving existing behavior.
- **Per-channel notification sounds**: The in-app "new message" audio notification is now selectable per channel. A new picker under **Settings → Notifications & Security** (shown when "Enable Audio Notifications" is on) lists each channel with a dropdown of bundled sounds — five standard tones (Classic Ding, Soft Chime, Classic Beep, Ping, Marimba Blip) and four fun ones (8-bit Coin, Ascending Arpeggio, Boop, Radio Squelch) — plus a **Silent** option and a **Preview** button. Every sound is synthesized at runtime from Web Audio oscillators (no audio files and no third-party samples, so the whole set is original/public-domain). Selections persist per channel in `localStorage`, the direct-message pseudo-channel has its own row (Meshtastic sources only), selections are scoped per source so the same channel number on two sources stays independent, and the default (Classic Ding) reproduces the previous hard-coded 800 Hz ding so existing behavior is unchanged for anyone who doesn't customize.

### Bug Fixes

- **Per-channel notification sounds: DM row + per-source scoping (#3414)**: Wired up the direct-message sound row and scoped channel-sound selections per source so the same channel number on two sources stays independent.
- **MeshCore hop-count decode**: The packed `out_path_len` is now decoded correctly, fixing the hop count for 2-byte path hashes on MeshCore contacts.
- **Auto-favorite checkbox layout (#3423)**: The Automatic Favorites Management checkboxes now sit beside their labels instead of above them.

## [4.10.0] - 2026-06-10

### Features

- **Auto Remote LocalStats — periodic `local_stats` requests to remote nodes (#3398)**: A new per-source automation (modeled on Auto Traceroute) periodically requests `local_stats` telemetry — noise floor, channel/air utilization, uptime, and packet counts — from remote nodes, so you can graph the health of nodes you don't physically own. Targets are chosen by a union of enabled filters: an explicit node list, role, the favorite flag, and a name regex. Requests go out as a unicast on the node's channel (shared PSK) rather than a PKI DM, which both bypasses the firmware's multi-hop-broadcast role gate (so `REPEATER`/`CLIENT` nodes answer too) and avoids stale-key fragility; `hop_limit` is sized to the target's observed distance. A round-robin scheduler polls one least-recently-polled target per tick with jitter, a schedule window, an airtime gate, and a minimum-interval rate limit, and is passive-mode aware. Responses flow through the existing telemetry pipeline — no new storage. Configure it under **Automation → Auto Remote LocalStats**.

- **Map Analysis: node search, marker spiderfy, and traceroute direction/weak-link filtering (#3399)**: Four enhancements to the Map Analysis view. (1) A toolbar **search box** hides non-matching markers and constrains traceroute link endpoints, matching long/short name, node id, and hex/decimal `nodeNum`. (2) **Overlapping markers** at the same coordinates now fan out ("spiderfy") so each node is individually selectable. (3) **Inbound/outbound traceroute separation**: hops are decomposed into directed RX/TX legs (each hop's SNR is measured at its receiver, so a hop arriving at the selected node is inbound and one leaving it is outbound), rendered with direction colours, opposite curvature, and SNR-tooltip arrows. (4) **Weak-link filtering + per-node summary**: persisted min-occurrences and min-SNR filters declutter links, and the inspector shows distinct links, in/out counts, observation counts, and average SNR. Frontend-only over the existing `/api/analysis/traceroutes` data — no migration or API change.

- **GeoJSON overlays on public, anonymous, embed, and dashboard maps (#3407)**: Custom GeoJSON overlay layers previously reached only authenticated users. Each layer now has an opt-in **Public** toggle (default off); flagged layers render on the public/anonymous map, the embed map, and the unified dashboard map, while private layers stay private — closing the prior gap where every layer was anonymously readable. The `/layers` and `/layers/:id/data` endpoints use optional auth (operators see all; anonymous callers get only public layers, with private data returning 404), and the embed surface gets its own public GeoJSON endpoints. Opt-in and secure by default.

- **Desktop: Apprise notifications bundled as a frozen sidecar (#3405)**: Desktop (Tauri) builds previously shipped the Node backend but no Python, so the Apprise notification engine the Docker image runs as a Python sidecar was unavailable — desktop users could only point at a remote Apprise API. Apprise is now frozen (via PyInstaller, with every notification plugin collected) into a single self-contained executable bundled alongside the Node binary, giving desktop full local Apprise support with no system Python. The Rust shell starts it on a free loopback port bound to `127.0.0.1` only, injects `APPRISE_URL` into the backend, and keeps it alive across backend restarts. (Known gap: macOS x86_64 builds are cross-compiled on an arm64 runner where PyInstaller can't cross-compile, so Intel macOS falls back to a remote Apprise API.)

- **Noise Floor in LocalStats telemetry (#3396)**: The `noiseFloor` (dBm) field that Meshtastic firmware 2.7.25 added to `LocalStats` is now captured and graphed alongside the other device LocalStats metrics (uptime, channel utilization, packet counts, heap, etc.) — it appears on the Device Info page and anywhere local-stats telemetry is charted, with integer (dBm) formatting. The protobufs submodule was bumped from v2.7.23 to v2.7.25; that bump is otherwise additive (new sensor enums and LoRa regions), with no field removals affecting MeshMonitor.

### Bug Fixes

- **MeshCore low-battery notifications never fired (#3417)**: The `meshcore_nodes.batteryMv` column was never populated — `persistContact()` omits it and the remote-telemetry scheduler wrote battery voltage only to the telemetry table (`mc_status_battery_volts`), not back to `meshcore_nodes`. Since `getLowVoltageNodes()` queries that column, it always returned zero rows and no Apprise/push alerts were sent regardless of the configured threshold. Fixed by persisting `batteryMv` to `meshcore_nodes` immediately after a successful `requestNodeStatus()` response in the scheduler.

- **Security tab leaked dead nodes and key-mismatch events across sources (#3406)**: `GET /api/security/dead-nodes` called `getAllNodes()` with no `sourceId`, so it returned dead nodes from *every* source (surfacing as 2000+ dead nodes for a single Meshtastic source); the `/api/security/key-mismatches` handler similarly ignored `sourceId` and showed repair-log events from every source. Both are now scoped to the requested source. The same fix wires the **Auto Remote LocalStats** section into the Automation sub-nav, which had been rendered and fully wired but was unreachable from the navbar because its nav item was missing.

- **Radio Statistics legend clipped counts; Packet Distribution lacked a total (#3400, #3401)**: The Radio Statistics legend clipped the raw count in parentheses mid-value (e.g. `Bad: 24.5% (2 ...`) because nowrap + ellipsis truncation was applied even to the horizontal RX/TX legends; truncation is now applied only in stacked mode, so the legends wrap and always show the full count. The Packet Distribution panel now shows a prominent grand total (`Total: N packets`) in its header.

- **Custom analytics "CSP Allowed Domains" were silently dropped (#3409)**: `getAnalyticsCspFromSettings()` short-circuited for *both* the `none` and `custom` analytics providers, so a "CSP Allowed Domains" value configured for a Custom Script never reached the `Content-Security-Policy` header — the configured origins were dropped from `script-src` and `connect-src`. The `custom` provider is no longer caught by that early-return guard, so the configured domains flow through.

## [4.9.4] - 2026-06-09

### Features

- **Local-node impersonation detection (#2584)**: Meshtastic channel messages carry no cryptographic sender authentication, so anyone on a channel can transmit a packet with a forged `from` field. Previously, a packet that spoofed our own locally-connected node's number was shown as one of our *outgoing* messages. MeshMonitor now detects this: a packet claiming `from == our local node` that arrived over RF (carries rx SNR/RSSI, travelled hops, or a radio transport) and was *not* one we recently sent is flagged `spoofSuspected`. Such messages are no longer rendered as our own — they show a red "⚠️ Possible impersonation of your node" badge in the channel view, and matching packets are highlighted in the Packet Monitor. False positives from our own packets being overheard/rebroadcast, echoed by MQTT, or replayed by store-and-forward are suppressed by matching the packet `id` against a short-TTL ring buffer of ids we originated. Detection is per-source. (Phase 1: self-node spoofing; PKI-DM verification and the Security-page/notification surface are tracked as follow-ups.)

- **Channels tab: full-height chat layout (#3385)**: The Channels tab now uses the full available viewport height and a single compact controls bar. The "Channels (N)" heading, the channel selector, the per-channel actions (info, mute, Mark-all-read), and the "Show MQTT/Bridge Messages" toggle all sit inline on one row — the redundant per-channel title bar (which duplicated the channel name the selector already shows) was removed. The message pane stretches from beneath that bar down to the message input, filling the remaining height dynamically on any screen size instead of being capped at a fixed height that left a large empty area below on tall monitors. Desktop changes are scoped to the Channels tab via `:has()`, so other tabs are unaffected. On mobile the bar collapses to just the channel selector plus a "⋯" overflow menu (info, mark-all-read, Show MQTT/Bridge, and the mute options) so the header stays on a single line; the iOS-PWA height handling is preserved.

- **Airtime cutoff: show contributing infrastructure nodes (#3392)**: The "Cutoff Airtime Utilization Threshold" section (Meshtastic Automation config) now trims the displayed Channel Utilization to at most 2 decimal places and, in neighbours mode, lists the 3 infrastructure nodes whose ChUtil was averaged into the reading (strongest RSSI first) — so it's clear which nodes are driving the cutoff decision.

- **`{DATE}` and `{TIME}` tokens for Auto Announce (#3382)**: Auto Announce messages can now include `{DATE}` and `{TIME}` tokens, rendered with the user's configured date/time format. Resolves #3382.

- **Export MeshCore packet monitor log as JSONL (#3391)**: The MeshCore Packet Monitor can now export its captured log as newline-delimited JSON for offline analysis. Resolves #3391.

- **System appearance theme selection (#3344)**: A new theme option that follows the operating system's light/dark appearance. (Thanks @wilhel1812.)

### Bug Fixes

- **`{NODECOUNT}`/`{DIRECTCOUNT}` tokens disagreed with the Sources "active" badge (#3389)**: The count tokens used the configurable `maxNodeAgeHours` window (default 24h) while the Sources panel "active" badge counts nodes heard in the last 2h, so an Auto-Acknowledge message could report e.g. "99/91" while the UI showed "62 active" for the same gateway. The tokens now use the same 2h active-node window the badge uses (across auto-ack / announce / geofence / timer / welcome and the auto-responder script env). Telemetry graphs keep the `maxNodeAgeHours` window to avoid a discontinuity.

- **Auto-Acknowledge `{LONG_NAME}`/`{SHORT_NAME}` resolved as `Unknown`/`????` (#3384)**: The auto-ack template resolver looked up the sender node without a `sourceId`. Under the multi-source composite `(nodeNum, sourceId)` primary key, an unscoped lookup returns the first matching row across *any* source — frequently a different source's row (or none), so the name tokens intermittently fell back to `Unknown`/`????` even when the originating source had the node's name on record (the channel-window title, which reads per-source, always showed it correctly). The lookup is now scoped to the manager's own `sourceId`, matching the already-correct auto-welcome path.

- **Telemetry charts distorted by nodes with bad hardware clocks (#3362)**: A node that reboots without GPS/NTP can broadcast telemetry stamped months or years into the future; those points passed the "last N hours" cutoff and stretched the auto-scaled chart X-axis so every telemetry graph collapsed into a sliver. Telemetry ingest now sanitizes future-dated timestamps at the repository chokepoint — a timestamp more than 1h ahead of server-receipt time (or non-finite) is replaced with the receipt time, and the node's claimed value is preserved in `packetTimestamp` for forensics. The averaged chart query also excludes future-dated rows, so estimates stored before this fix no longer distort the axis. Absurdly-old embedded times are left untouched (indistinguishable from buffered/store-forward telemetry at ingest, and already excluded by the chart's time-window cutoff).

- **Dashboard map ignored the Map Pin Style setting (#3364)**: The unified dashboard map always drew pins regardless of the configured Map Pin Style; it now respects the setting. Resolves #3364.

- **MeshCore showed "Disconnected" while status was still loading (#3380)**: A MeshCore source now displays "Connecting…" during the initial status load instead of momentarily reading as Disconnected. Relates to #3379.

### Security

- **Map Analysis positions endpoint now enforces `viewOnMap` and private-position gates (#3366)**: The analysis positions endpoint (used by Map Analysis "Trails") did not apply the same channel `viewOnMap` and private-position permission checks as the rest of the map, which could expose GPS history to users lacking the required permissions. The gates are now enforced on that endpoint. Resolves #3365.

### Dependencies

- Bumped: `react-router-dom` 7.16.0 → 7.17.0 (#3378), `@tanstack/react-query` 5.100.14 → 5.101.0 (#3377), `protobufjs` 8.4.2 → 8.6.1 (#3376), `@tanstack/react-query-devtools` (#3375), `morgan` 1.10.1 → 1.11.0 (#3374), `i18next` 26.2.0 → 26.3.1 (#3373), `lucide-react` 1.16.0 → 1.17.0 (#3372), `@tanstack/react-virtual` 3.13.26 → 3.14.2 (#3371), the production-dependencies group (9 updates, #3370), `@types/node` (#3368), and `codecov/codecov-action` 6 → 7 (#3367).

## [4.9.3] - 2026-06-07

### Features

- **Position Estimation moved to Global Settings**: Position estimation is a single global, cross-source batch job (one set of `position_estimation_*` keys, one scheduler pooling traceroute + NeighborInfo observations across all Meshtastic sources). It previously rendered in the per-source Automation tab, which implied per-source configuration, was hidden for `mqtt_bridge` sources, and mismatched the backend (its status/run-now/save endpoints are gated by `settings:read`/`settings:write`, not `automation`). It now lives in **Global Settings → Position Estimation**, gated on `settings:write`. Resolves #3360.
- **Maximum acceptable accuracy cutoff for position estimates**: New global setting `position_estimation_max_uncertainty_km` (0 = no limit). When set, any solved estimate whose uncertainty radius exceeds the ceiling is discarded instead of stored, and that node's now-too-uncertain estimate is cleared — so low-confidence guesses (dominated by the ~5 km single-anchor default) stop drawing huge circles on the map. The last-run summary reports how many estimates were discarded.
- **"Show Accuracy" governs estimated-position circles**: The estimated-position uncertainty circles on the map are now controlled by the existing **Show Accuracy** map toggle (previously tied to "Show Estimated Positions"), so one control governs every accuracy overlay. The estimated markers stay under "Show Estimated Positions"; a circle is drawn only when both are on.
- **Sources sidebar — Edit mode for reordering**: Drag-to-reorder handles are now hidden by default and revealed via an **Edit** toggle next to **+ Add** (gated on `sources:write`), keeping the sidebar uncluttered when reordering isn't needed. Resolves #3355.
- **Sources sidebar — resizable width**: The dashboard Sources sidebar can be resized by dragging its right edge; the chosen width persists per browser (200–480px) and is keyboard-accessible. Resolves #3356.

### Bug Fixes

- **MQTT broker source node count flickered on selection (#3354)**: The MQTT broker card's node count alternated (e.g. 11 ↔ 12) depending on which source was selected. The `/:id/nodes` endpoint injects the broker's synthetic gateway node when it isn't persisted, but `/:id/status`'s `getNodeCount` (a plain `COUNT(*)`) did not, so the badge disagreed with the node list and with the selected-source live count. `/status` now mirrors the injection, so the count matches the list and stays stable regardless of selection.
- **Settings section-nav buttons did not scroll**: On the standalone Global Settings page, none of the section-nav ("jump to section") buttons scrolled. `<body>` computes to `overflow-y: auto` but isn't the actual scroller (the window is), and `SectionNav` picked it and called `body.scrollBy()` — a no-op. The nearest-scrollable-ancestor search now requires the element to be genuinely scrollable (`scrollHeight > clientHeight`) and skips `<body>`/`<html>`, falling through to window scrolling.

## [4.9.2] - 2026-06-06

### Features

- **Reorderable Sources list on the Unified View**: Admins can now drag-and-drop the source cards in the Dashboard / Unified View sidebar to control their order, mirroring the existing channel-reorder UX. The order is stored server-side (new `sources.displayOrder` column, migration 081) so it is shared across all viewers, and a grab handle only appears for users with `sources:write`. The Unified aggregate card stays pinned at the top and is not draggable; new sources append to the end of the list. Resolves #3338.
- **Notifications space for MeshCore sources**: MeshCore sources now have a dedicated **Notifications** tab (previously the notifications UI only existed for Meshtastic sources, so the voltage low-battery threshold added in 4.9.1 was unreachable from a MeshCore source). The shared notifications settings are now source-type aware: for MeshCore they show only the controls that actually work — voltage (mV) low-battery threshold, inactive-node, new-node, server events, monitored-node picker, and Web Push / Apprise delivery — and hide Meshtastic-only options (percentage threshold, direct messages, emoji reactions, MQTT, traceroute, channel selection, and keyword filtering). The Meshtastic notifications page no longer shows the irrelevant mV field. Resolves #3331.
- **MeshCore inactive-node notifications**: Inactive-node alerts now fire for MeshCore sources. The service previously iterated every source but only queried the Meshtastic node table, so MeshCore monitored nodes never alerted. It now has a MeshCore branch that reads `meshcore_nodes.lastHeard` (stored in milliseconds, unlike Meshtastic's seconds) and reconstructs the `mc:<sourceId>:<pubkey>` monitored-node ids.
- **MeshCore new-node notifications**: "New node discovered" notifications now fire for MeshCore. They trigger on the first real-time contact advert (not bulk contact-list sync, so reconnecting to a device with many saved contacts won't storm notifications), carry the advertised display name and device-type label (Companion / Repeater / Room Server), and de-duplicate per public key for the session.

### Bug Fixes

- **migrate-db TABLE_ORDER out of sync with the schema (#3337)**: The SQLite → PostgreSQL/MySQL migration CLI's explicit table ordering had drifted: nine 4.x tables (`waypoints`, `embed_profiles`, `geofence_cooldowns`, the four `meshcore_*` tables, `news_cache`, `user_news_status`) were missing and a stale `key_repair_state` entry referenced a table that never existed. Unlisted tables were still migrated via the catch-all fallback (no data was lost), but they now have explicit FK-safe positions, the new source-scoped tables participate in the `sourceId` backfill, and a regression test enumerates the Drizzle schema to fail CI if a future table is added without being registered. The migration docs now also recommend running the tool from the Docker image tag matching the *source* database's version rather than `latest`, to avoid mid-migration schema mismatches.
- **Channels tab layout broken on installed iOS PWAs (infinite scroll + dead space below the input)**: On the Channels tab in an installed iOS PWA the message list grew without bound — the page scrolled forever and the send bar was pushed off-screen — and even once bounded, a large dead-space gap remained below the input. The causes were iOS-WebKit-specific (all invisible on Chrome/desktop, which masked them): (1) `.app-main`'s default flex `min-height: auto` refused to shrink below its content, so the message list expanded it past the viewport — fixed with `min-height: 0` and an `overflow: hidden` backstop; (2) iOS does not reliably propagate a definite height down the nested conversation flex chain, so `flex-grow`/grid-`1fr`/auto-margin all left the message list short and the send bar floating — the message list is now given a deterministic, measured pixel height (`ResizeObserver` in `ChannelsTab`) so the in-flow send bar lands at the bottom; (3) `position: sticky; bottom: 0` on the send bar resolved `bottom: 0` against the safe-area-inset viewport on iOS, pinning the bar ~34px (the home-indicator inset) above the real bottom — removed, since the deterministic height already places the bar correctly; and the doubled bottom padding (`.app-main`, conversation, section) was trimmed on mobile. Regression from the #3307 PWA dead-space fix.
- **Channel reorder could replace a Meshtastic channel with a MeshCore one**: The `POST /api/channels/reorder` handler read the current channels with an unscoped `getAllChannels()` and keyed them into a slot-indexed map. Because MeshCore and Meshtastic channels share the `channels` table and both use slot ids 0-7, a MeshCore channel occupying the same slot could win the lookup and be written back to the Meshtastic device. The reorder read and database writes are now scoped to the source being edited (`reorderManager.sourceId`), keeping each source's channels isolated.

## [4.9.1] - 2026-06-05

### Features

- **MeshCore low-battery alerts (voltage-based)**: Low-battery notifications now work for MeshCore sources. MeshCore devices report battery as a voltage (mV) rather than a 0-100 percentage, so a new per-user voltage threshold (default 3300 mV) is compared against each monitored node's `batteryMv`. The Notifications settings expose both thresholds — percentage for Meshtastic, mV for MeshCore — and the monitored-node picker now lists all MeshCore nodes (not just those with a GPS fix) so battery-powered companions can be selected. Resolves #3331.
- **Airtime cutoff — neighbour-averaged source**: The airtime-utilization cutoff (Automation page) can now measure Channel Utilization from *nearby infrastructure* instead of the local node. In "Nearby infrastructure" mode it averages the Channel Utilization of the 3 strongest-RSSI directly-heard (0-hop) router/repeater nodes — useful when a well-placed node under-reports the wider mesh. Default remains the local node's own Channel Utilization; the live banner shows which source is in use and how many neighbours were sampled.

### Fixes

- **MQTT broker source dashboard/map showed no nodes**: `MqttBrokerManager` was missing the `getAllNodesAsync` / `getConnectionStatus` / `getDeviceConfig` methods that the consolidated `/api/poll` (and `/api/device/tx-status`, `/api/messages/unread-counts`) endpoints call, so those endpoints threw `TypeError: ... is not a function` and returned HTTP 500 for `mqtt_broker` sources. The dashboard and map therefore received no node data and showed no positions/pins, even though node positions were being ingested and stored correctly. The broker manager now implements the same DB-backed read methods as `MqttBridgeManager`.

## [4.9.0] - 2026-06-05

# MeshMonitor v4.9.0

Feature release adding **low-battery alerts** for monitored nodes, an **airtime-utilization cutoff** that automatically pauses bot automations when the mesh is busy with real traffic, a **time-range selector** for the Device Info telemetry graphs, and a **`{LAST_HOP}`** automation template variable — plus authoritative **ignored-node re-application** and fixes to MQTT telemetry ingestion, MeshCore, and the API rate limiter.

### Features

- **Low-battery alerts (#3305)**: New per-user notification that fires when a monitored Meshtastic node's battery drops below a configurable threshold, delivered through the existing notification fan-out (Apprise / Web Push / Desktop). Reuses the inactive-node monitored-nodes list; threshold, check interval, and cooldown are configurable, with per-user/source rate limiting and `nodes:read` permission gating.
- **Airtime utilization cutoff (#3311)**: A new "Cutoff Airtime Utilization Threshold" (default 30%) on the Automation page. When the connected node's self-reported Channel Utilization exceeds the threshold, all transmitting automations (auto-traceroute, auto-announce, auto-ack, auto-ping, auto-responder, auto-welcome, timers, geofence, time-sync, remote-admin-scan, key-repair) pause so bots stop adding traffic while real activity is heavy, then resume automatically once utilization drops. A live banner shows current utilization and whether automations are paused. Manual sends are never blocked.
- **Telemetry time-range selector (#3312)**: A time-range selector (15m–7d) on the Device Info telemetry graphs for the locally connected node; the selected window is remembered per browser.
- **`{LAST_HOP}` automation variable (#3318)**: New template variable for autoresponder and auto-ack messages that resolves the last relay node — short name when known, hex byte when the relay isn't in the node database, or `unknown` when there's no relay info — matching the Packet Monitor display logic.
- **Ignored nodes auto-reapply (#2601)**: The per-source ignore list is now authoritative. When a device's on-board node database fills up it silently drops ignores and reports the node as un-ignored; MeshMonitor now re-applies the ignore flag for any listed node that reappears without it — for both newly discovered and existing nodes, across SQLite/PostgreSQL/MySQL. The ignore is also re-pushed to the locally-connected node (a local admin command, no mesh traffic) so the radio resumes blackholing the node's packets at the firmware level, with a per-node cooldown to avoid command storms.
- **MeshCore message date separators (#3316)**: MeshCore chat now shows date separators between messages from different days.

### Fixes

- **MQTT telemetry key normalization (#3314)**: Environment/device/air-quality/power metrics ingested via MQTT were stored under group-prefixed protobuf keys (e.g. `environment.barometricPressure`) instead of the canonical short keys used by serial ingestion (`pressure`), leaving MQTT-sourced environment data invisible in the UI graphs. MQTT now writes the canonical keys and units, and a migration rewrites existing dotted rows so historical data becomes visible.
- **Averaged telemetry graph query on PostgreSQL (#3312)**: The averaged query passed the time-bucket interval as a bound parameter, so PostgreSQL's `GROUP BY` functional-dependency check treated the SELECT and GROUP BY buckets as different expressions and rejected it (`column telemetry.timestamp must appear in the GROUP BY clause`) — returning HTTP 500 from `GET /api/telemetry/:nodeId` on Postgres-backed deployments. The interval is now inlined as a literal and the query orders by the grouped bucket expression. A PostgreSQL regression test (run against the CI `postgres:16` service) now covers the averaged query.
- **Telemetry graph averaging (#3312)**: Graph averaging now scales to a manageable point count for any window on all database backends. Previously PostgreSQL/MySQL returned only the newest ~5000 rows with no averaging, so long windows (e.g. "Last 168 hours") were silently truncated to roughly the most recent 12 hours on chatty nodes. Short windows keep near-full resolution while long windows return the full history downsampled.
- **MeshCore packet log timestamps (#3317)**: Widened `meshcore_packet_log` timestamp/createdAt columns to BIGINT to avoid overflow.
- **MeshCore sidebar icons (#3306)**: Use lucide sidebar icons matching the MQTT/Meshtastic styling.
- **PWA chat input (#3307)**: Removed dead space below the chat input in the installed PWA.
- **API rate limiter (#3309)**: Exempt RFC 1918 / loopback IPs from the API rate limiter so local/reverse-proxy traffic isn't throttled.
- **Apprise configuration (#3321)**: Fixed a UNIQUE constraint error when configuring Apprise for a source.
- **Unified node count (#3321)**: Include MeshCore nodes in the unified source node count.

## [4.8.3] - 2026-06-02

# MeshMonitor v4.8.3

Patch release adding **active MeshCore node discovery** (and reciprocal discoverability), a dedicated **MQTT bridge Configuration page** with per-bridge publish filtering, plus correctness fixes to MeshCore private-key validation, hashtag-channel creation, and reconnect stability.

## Features

### MeshCore

- #3302 feat(meshcore): active node discovery (Discover Nearby Nodes / Repeaters) — proactively discover nearby MeshCore nodes and repeaters on demand.
- #3303 feat(meshcore): respond to discovery requests (be discoverable) — answer inbound discovery requests so this node is itself discoverable by peers.

### MQTT

- #3294 feat(mqtt): dedicated bridge Configuration page with per-bridge publish filter — manage MQTT bridges from a dedicated Configuration page, including a per-bridge publish filter.
- #3299 feat(mqtt): slim bridge source-edit modal to basics, deep-link to Configuration page — the per-source bridge edit modal is trimmed to the essentials and deep-links to the full Configuration page.

## Fixes

- #3301 fix: correct MeshCore private key validation to 128 hex chars (64 bytes) — MeshCore private keys are now validated as 128 hex characters (64 bytes).
- #3298 fix(meshcore): allow adding new hashtag channels (fixes #3297) — adding a brand-new MeshCore hashtag channel now works.
- #3270 fix(stability): close transport-level orphan-reconnect flap — a transport-level reconnect flap from orphaned connections is now closed out.
- #3283 fix(build): pin legacy-peer-deps in .npmrc so npm ci stays in sync — pins `legacy-peer-deps=true` in `.npmrc` so `npm ci` and `npm install` resolve dependencies identically.

## Documentation

- #3292 docs: document OIDC first-user auto-admin behavior — documents that the first user to log in via OIDC is automatically granted admin.

## Maintenance

- Dependency bumps via Dependabot: production dependencies group (7 updates), development dependencies group, `react-router-dom` 7.15.1→7.16.0, `puppeteer` 25.0.4→25.1.0, `concurrently` 9.2.1→10.0.1, `@typescript-eslint/eslint-plugin` and `@typescript-eslint/parser`, and Rollup linux ARM binaries.

## [4.8.2] - 2026-05-31

# MeshMonitor v4.8.2

Patch release centered on packet observability: a new **Unified Packet Monitor** spanning every source and a dedicated **MeshCore Packet Monitor** with click-to-open packet decoding and hashtag-channel support. Also adds telemetry unit auto-scaling, richer dashboard map popups, and a round of stability and rendering fixes.

## Features

### Packet Monitoring

- #3252 feat(packets): add Unified Packet Monitor across all sources — a cross-source packet monitor that aggregates packet activity from every connected source into one view.
- #3268 feat(meshcore): MeshCore Packet Monitor via LogRxData — opt-in capture of MeshCore OTA packets through the `LogRxData` stream, persisted to `meshcore_packet_log`, with its own monitor view.
- #3273 feat(meshcore): decode packet contents in a click-to-open modal — click any captured MeshCore packet to open a modal that decodes its contents.

### MeshCore

- #3277 feat(meshcore): support hashtag channels — recognize and handle MeshCore hashtag (`#`) channels.
- #3259 feat(meshcore): dashboard neighbor links, saved-password neighbor queries, on-demand remote console — render MeshCore neighbor links on the dashboard, allow neighbor queries using saved passwords, and open the remote console on demand.

### Telemetry

- #3261 feat(telemetry): auto-scale current/power units and humanize uptime — current/power telemetry values auto-scale to appropriate units and uptime is rendered in human-readable form.
- #3262 feat(telemetry): clickable source jump buttons on Unified Telemetry — the source labels at the top of the Unified Telemetry page are now clickable pills that smooth-scroll to their section's card grid. The header bar is sticky so the pills stay reachable while scrolling, and the pill for the section nearest the top is highlighted as the active jump target.
- #3258 Make traceroute history limit configurable — the traceroute history retention limit is now operator-configurable.

### Map

- #3256 feat(dashboard-map): rich node popup with per-source/protocol breakdown — the dashboard map node popup now shows a per-source and per-protocol breakdown.
- #3253 feat(map): add persisted Show Waypoints visibility toggle — the Map Features panel on the dashboard and Nodes maps now has a **Show Waypoints** checkbox that controls waypoint marker visibility. Defaults to on and is persisted per-user via map preferences, alongside the existing Show RF / UDP / MQTT / Traceroute toggles.

## Fixes

- #3270 fix(stability): tear down orphaned transport on reconnect — on reconnect, an orphaned transport left over from a prior session is now torn down rather than leaking.
- #3274 fix(packets): include MeshCore OTA packets in Unified Packet Monitor — MeshCore OTA packets now appear alongside Meshtastic packets in the Unified Packet Monitor.
- #3263 fix(mqtt): stop rxTime=0 from rendering messages at Unix epoch (Dec 1969) — messages with `rxTime=0` no longer render with a December 1969 timestamp.
- #3260 fix(telemetry): convert temperature values, not just unit labels — temperature conversion now converts the underlying value, not only the displayed unit label.
- #3257 fix(map): make RF/UDP/MQTT visibility toggles additive per node — the RF/UDP/MQTT map visibility toggles now combine additively per node instead of overriding one another.
- #3254 fix(meshcore): make all mobile bottom-bar tabs reachable — every MeshCore mobile bottom-bar tab is now reachable.

## Documentation

- #3267 docs(meshtasticd): add physical LoRa hardware compose example — adds a Docker Compose example for physical LoRa hardware with meshtasticd.

## [4.8.1] - 2026-05-28

# MeshMonitor v4.8.1

Patch release combining a **MeshCore automation suite**, an auto-acknowledge automation tier, a connection-stability fix for TCP Meshtastic sources, and a round of security and input-validation hardening from CodeQL.

## Features

### MeshCore Automations

- #3249 feat(meshcore): auto-announce, auto-responder, and timer triggers — three new per-source automations in the MeshCore Automation view:
  - **Auto-Announce** — periodically broadcast a templated status message to selected channels on an interval or cron schedule, with an optional advert burst, live preview, and Send Now.
  - **Auto-Responder** — reply to incoming messages matching an operator-defined regex with a text response or a script, with per-channel/DM filtering and per-sender cooldown.
  - **Timer Triggers** — schedule recurring text/advert/script actions, each on its own cron or interval.
  - Shared token expansion (`{VERSION}`, `{DURATION}`, `{CONTACTCOUNT}`, `{COMPANIONCOUNT}`, `{REPEATERCOUNT}`, `{ROOMCOUNT}`, `{NODE_NAME}`, `{NODE_ID}`) across all three, surfaced in the UI via an inline token legend.
- #3245 feat(meshcore): auto-acknowledge automation with channels, DM, and macros — operator-configurable auto-ACK rules per source with per-channel/DM scope and templated macro responses.

## Fixes

- #3248 fix(stability): guard handleConnected against transport-swap race (#3247) — on TCP Meshtastic sources, `handleConnected` could observe `this.transport` get nulled during its own async setup chain (notifyNodeConnected, channel snapshot), causing `sendWantConfigId` to throw `Transport not initialized`. The catch block then treated that as a transient post-connect reset and tore down the (still-healthy) session, reproducing the same race on the next reconnect — producing a deterministic 3×/min reconnect loop on otherwise-fine TCP sockets. The handler now captures the transport reference at entry and the catch block distinguishes "transport went away mid-handshake" (silent bail) from a genuine transport-layer send failure (existing teardown path).
- #3240 fix: add input validation for MeshCore neighbor publicKey parameters — validate-and-extract pubkey for neighbor endpoints to address CodeQL `js/user-controlled-bypass`.

## Security

- #3246 fix(security): remediate polynomial-ReDoS, log-injection, and regex-DoS CodeQL findings — hardens several user-input code paths against denial-of-service via crafted regular expressions and log-injection patterns surfaced by CodeQL static analysis.

## Other

- #3208 chore(i18n): translations update from Hosted Weblate.

## [4.8.0] - 2026-05-27

# MeshMonitor v4.8.0

Minor release focused on **MeshCore path intelligence and UX refinements**. Adds route visualization on the map, automatic path discovery and neighbor collection from repeaters, @mention highlighting with delivery status indicators, and a fully mobile-responsive MeshCore layout. Also improves MQTT reconnection behavior and fixes room server auto-sync persistence.

## Features

### MeshCore Path Intelligence

- #3231 feat(meshcore): Show Paths map feature with hop-count colored lines — visualize MeshCore contact routes on the map. Lines are colored by hop count (green for direct, orange for 2-3 hops, red for 4+ hops). Toggle paths on/off from the map toolbar.
- #3232 feat(meshcore): add Discover Path button using firmware CMD 52 — manually trigger path discovery to any companion contact. The button appears in the contact-detail panel and sends the MeshCore binary request for route establishment.
- #3234 feat(meshcore): handle path discovery response push (0x8D) — process firmware push responses that return discovered paths. Routes are stored and used for map rendering and the contact-detail panel.
- #3238 feat(meshcore): neighbors support for repeaters with CLI parsing, name resolution, and map rendering — query repeater neighbor tables via the binary protocol, parse structured responses (pubkey prefix, SNR, last-heard), resolve prefixes to full contact names, persist to `meshcore_neighbor_info`, and render neighbor links on the map and in the Map Analysis inspector panel.

### MeshCore Auto-Pathfinding

- #3237 feat(meshcore): add Auto-Pathfinding automation tab — new Automation view for MeshCore sources with configurable periodic path discovery and neighbor collection. Discovers paths to all companion contacts and queries neighbor lists from all repeaters on a configurable schedule (default: every 5 minutes between requests, repeat every 24 hours). Supports independent toggles for path discovery and neighbor collection, with configurable inter-request delay to avoid RF flooding.

### MeshCore UX Improvements

- #3236 feat(meshcore): @mention highlighting and delivery status indicators — messages containing `@YourName` are visually highlighted. Sent DMs now show delivery status (pending / confirmed / failed) with timestamp tooltips.
- #3235 feat(meshcore): add node navigation, clickable names, and search filtering — contact names in messages are clickable and navigate to that contact's DM thread. Added search/filter bar to the Nodes view for quick lookup by name or public key.
- #3230 feat(meshcore): add mobile-responsive layout and collapsible sections — the MeshCore page adapts to mobile viewports with a list/detail toggle pattern, collapsible sections, and touch-friendly controls.

### General

- #3233 feat: add Delete/Purge buttons to map node popup — quickly remove stale nodes directly from the map without navigating to the nodes list.
- #3224 feat: pre-populate radio NodeDB via add_contact before PKI DMs — when sending a PKI-encrypted DM to a node not yet in the radio's NodeDB, MeshMonitor first inserts it via `add_contact` so the radio can encrypt and route correctly.

## Fixes

- #3239 fix(meshcore): load saved room Auto-Sync config and retry room login — room auto-sync checkbox and interval were never loaded from the database. Added GET endpoint and frontend loading. Also added 3-attempt retry with 2s delay to room login for reliability over lossy RF links.
- #3241 fix(mqtt): shared reconnect coordinator to prevent aggregate retry storms — multiple MQTT clients per bridge (subscriber + publisher pool entries) each ran independent backoff timers, producing once-per-second aggregate retries. Added `MqttReconnectCoordinator` that manages a single shared exponential backoff timer (1s to 60s) for all clients targeting the same broker.
- #3223 fix: prevent false circuit-breaker trips when watchdog upgrade succeeds — watchdog upgrade success was incorrectly counted as a failure, triggering the circuit breaker.
- fix: classify neighbor links by transport type and filter by RF/UDP/unknown — neighbor link lines on the map analysis layer now distinguish transport types with appropriate styling.

## [4.7.4] - 2026-05-26

# MeshMonitor v4.7.4

Patch release focused on MeshCore protocol completeness and multi-source improvements. Adds Tier 1 and Tier 2 MeshCore protocol features (contact management, time sync, reboot, key management), room server integration, trace path diagnostics with per-hop SNR, TX power configuration, and cross-source NodeInfo copying. Also fixes MQTT bridge creation without an existing broker and clipboard handling in non-HTTPS contexts.

## Features

- #3218 feat(meshcore): add Tier 1 protocol gap features — contact remove/export/import, repeater neighbour list, device time sync, enhanced stats endpoints, and send-confirmed RTT event. Export produces `meshcore://` URLs; import accepts both raw hex and `meshcore://` URLs via a paste dialog in the Nodes view. Neighbour query uses the binary request protocol for structured data (pubkey prefix, SNR, last-heard). Sync Time button appears next to the RTC drift display in the Info view.
- #3219 feat(meshcore): add Tier 2 protocol features — device reboot (danger-gated), Ed25519 private key backup/restore in the Configuration view's new Device Management section. All operations require confirmation and are audit-logged.
- #3214 feat(meshcore): add room server integration — room server protocol support for MeshCore sources.
- #3212 feat(meshcore): add trace path diagnostic for per-hop SNR measurement — trace path command with structured per-hop signal quality data for MeshCore routes.
- #3210 feat(meshcore): add TX power configuration — TX power level setting for MeshCore devices.
- #3213 #3215 feat(nodes): add Copy NodeInfo from another source — cross-source node information copying with button visibility and API routing fixes.

## Fixes

- #3221 fix(meshcore): add pretty labels for local-node poller telemetry types — display friendly names for MeshCore telemetry types instead of raw identifiers.
- #3220 fix(meshcore): clipboard fallback for non-HTTPS contexts — clipboard operations work correctly when the app is not served over HTTPS.
- #3217 fix(sources): allow MQTT Bridge creation without an existing Broker — removes the requirement for a pre-existing broker when creating an MQTT bridge source.
- #3216 fix(nodes): Copy NodeInfo button visibility and API routing — fixes UI visibility and API endpoint routing for the cross-source NodeInfo copy feature.

## [4.7.1] - 2026-05-25

# MeshMonitor v4.7.1

Patch release. Fixes a per-source dashboard regression where the Channels tab inflated its visible channel list with the global Channel Database (server-side MQTT decryption PSK storage). A meshtastic_tcp source like "Sandbox" — with three real channels configured on the device — was showing ~25 entries because every MQTT-bridge-observed channel name across every other source got merged in.

## Fixes

- #3175 fix(channels): hide global Channel Database entries in per-source view — `ChannelsTab` gains a `sourceId` prop; when set (per-source view via `/source/:id/*`), the global `channel_database` entries are NOT merged into `getAvailableChannels`. The unified / cross-source view keeps merging them as before. The `messages` and `channels` arrays were already source-scoped by the poll endpoint on the server, so no client-side filter is needed for those.


## [4.7.0] - 2026-05-24

# MeshMonitor v4.7.0

Minor release. Headline features are **MeshCore Remote Administration** — a full CLI-over-encrypted-DM admin surface for distant MeshCore nodes plus an in-app console for the locally connected device — and **MQTT bridge topic rewriting**, restored from the (briefly merged + reverted) #3170 with the configuration UI moved to the **broker** edit modal so a single dialog covers every bridge attached to that broker. Also reverts the #3169 / #3170 per-source MQTT dashboard shell that replaced the full v4.6.6 dashboard for broker and bridge sources; those source types fall through to the full Meshtastic dashboard again with all the Channels / Telemetry / DMs / Map surfaces intact.

## Features

### MeshCore Remote Administration

- #3160 feat(meshcore): add remote-administration console with encrypted credentials — new `MeshCoreRemoteConsole` mounted in the contact-detail panel for Repeater / Room Server contacts. Sends CLI commands as encrypted DMs (txt_type=CliData) via meshcore.js, routes replies through a new `cli_reply` bridge event so admin output never lands in the chat log. `loginToNode` populates the remote's ACL; saved passwords are AES-256-GCM-encrypted with an HKDF-derived key from `SESSION_SECRET` and persisted in `meshcore_nodes.adminCredential` (migration 070). A 4-byte `kid` fingerprint on each envelope makes `SESSION_SECRET` rotation detectable and surfaced as a banner instead of a silent auth-tag failure. New `remote_admin` per-source permission resource gates the entire surface.
- #3161 feat(meshcore): stats panel, quick-action buttons, danger-command guard — `MeshCoreRemoteStatsPanel` renders `getStatus` output (uptime, battery, queue, RSSI/SNR, packets RX/TX, air time, errors) with 30 s auto-refresh. Quick-action buttons pre-fill the input for `ver` / `stats` / `neighbors` / `clock` / `clock sync` / `advert` / `reboot`. Destructive commands matching `/(reboot|erase|clkreboot|factory)/i` route through a typed-name confirmation modal client-side AND a `DANGER_CONFIRM_REQUIRED` 400 server-side, enforced on every CLI route.
- #3162 feat(meshcore): local-device CLI console in Configuration view — `MeshCoreLocalConsole` for the physically-connected node. Dispatch is device-type-aware: Repeater / Room Server → forwarded to `sendRepeaterCommand` (native serial CLI); Companion → `runSyntheticLocalCli` interprets `ver` / `stats [core|radio|packets]` / `clock` / `advert` / `help` against existing companion-protocol bridge commands. `CliConsoleBody` extracted as a shared primitive consumed by both consoles.
- #3165 feat(meshcore): ACL setperm form, command history, internal docs — `MeshCoreAclManager` provides a structured `setperm <pubkey> <level>` form (pubkey input + Remove / Guest / ReadWrite / Admin dropdown) mounted alongside the body for Repeater / Room Server targets. `CliConsoleBody` gains ↑/↓ command history (50 entries, de-duped, draft preserved) and a `runCommand` imperative handle so the ACL form shares one transcript with free-typed commands. New `docs/internal/dev-notes/MESHCORE_REMOTE_ADMIN.md` documents the protocol, credential store design, danger guard, and the local / remote dispatch table.
- #3167 feat(meshcore): persistent transcript + per-command audit log — transcript restored from `sessionStorage` on mount and persisted on every change, keyed by `targetId` (cap 200 entries). Every CLI command + login outcome + credential mutation writes a distinct audit row via a new `auditMeshcoreEvent` helper. Canary test asserts the plaintext password never appears in any audit details across every emission path.

### MQTT topic rewriting (broker-managed)

- #3173 feat(mqtt): bridge topic rewrites managed from broker settings — re-introduces the topic-rewriting feature originally from #3170 (which was reverted in #3172 alongside the #3169 dashboard shell), with the configuration UI moved into the broker's legacy edit modal. Operators see one collapsible panel per bridge attached to that broker; each panel exposes Downlink and Uplink columns with literal `from` → `to` prefix rules. Broker save fires first; per-bridge PUTs follow for any changed bridge config. Backend (`applyTopicRewrite`, publish-path integration, validator) is unchanged from #3170 — see [`docs/features/mqtt-broker.md`](docs/features/mqtt-broker.md#topic-rewriting).

## Fixes

- #3172 revert(mqtt): restore v4.6.6 per-source dashboard for broker and bridge — reverts PR #3169 (per-source detail dashboard shell) and #3170 (bridge topic rewriting, which depended on #3169's UI files). The #3169 shell replaced the full v4.6.6 MQTT dashboard (Channels / Telemetry / DMs / Map) with a thin Map + Settings tab pair, regressing significant functionality. MQTT broker and bridge sources fall through to `App` again as they did in v4.6.6. The topic-rewriting feature is re-introduced in #3173 with the config UI hosted on the broker side.

## Docs

- #3165 docs: new `docs/internal/dev-notes/MESHCORE_REMOTE_ADMIN.md` covering the protocol surface, credential store / HKDF / kid design, danger guard (client + server enforcement), local-vs-remote dispatch table, `CliConsoleBody` primitive, and an explicit "tempting but not worth doing" section. CLAUDE.md read-order updated to point new agents at it before they touch MeshCore admin code.
- This release: `docs/features/meshcore.md` adds a Remote Administration section covering the remote and local consoles, credential store, and audit log. `docs/features/mqtt-broker.md` updates the topic-rewriting section to reflect the broker-side configuration UI.


## [4.6.5] - 2026-05-22

# MeshMonitor v4.6.5

Patch release adding a **read-only MQTT Bridge dashboard**, a MeshCore telemetry tab in the source-agnostic dashboard, and a handful of cross-source / unified-view fixes. MQTT Bridge sources now have their own "Open" button on the source list and render the full Meshtastic dashboard with every transmit surface suppressed — bridges ingest but never send, so send composers, DM action buttons, Device Configuration, Remote Administration, and Automation tabs are all hidden. Server-side, `MqttBridgeManager` now implements the Meshtastic-shaped methods the consolidated `/api/poll` and `/api/connection` endpoints call through `resolveSourceManager` — without those, the bridge dashboard 500'd before any data could render. Standalone `mqtt_bridge` sources are also now valid targets for the meshtastic_tcp client-proxy `mqttLink`.

## Features
- #3143 feat(mqtt-bridge): mirror dashboard for MQTT Bridge sources — adds an Open button to `mqtt_bridge` cards and routes to a read-only mirror of the Meshtastic dashboard. Suppresses every TX surface: send composers (Channels + DM), the four top DM action buttons (Traceroute / Exchange Node Info / Exchange Position / Request Neighbor Info), the matching DM Actions dropdown entries (Traceroute / Exchange / Request Telemetry / Scan for Admin), and the Device Config / Remote Admin / Automation sidebar tabs. The Channels picker also relaxes the per-channel permission filter for bridge mode since bridges routinely see channel slots outside `0-7` from upstream nodes with custom configs, and the "Show MQTT messages" toggle is hidden because every bridge packet has `viaMqtt=true` and the filter would always blank the list.
- #3142 feat(meshcore): add Telemetry dashboard tab via source-agnostic Dashboard (#3139)
- #3136 feat(mqtt): allow standalone mqtt_bridge as client-proxy target (#3134) — a `meshtastic_tcp` source's `mqttLink` configuration now accepts either an `mqtt_broker` or a standalone `mqtt_bridge` source as its parent.

## Fixes
- #3143 fix(mqtt-bridge): wire `MqttBridgeManager` into the consolidated poll path — adds `getConnectionStatus`, `getAllNodesAsync`, `getDeviceConfig`, `getDeviceNodeNums`, and `getSecurityKeys` so `/api/poll?sourceId=<bridge>` and `/api/connection?sourceId=<bridge>` stop throwing `TypeError: ... is not a function`. `mapDbNodeToDeviceInfo` and `loadAllNodesAsDeviceInfo` extracted to `src/server/utils/dbNodeMapper.ts` so both managers share the projection.
- #3143 fix(mqtt-bridge): suppress env-default Meshtastic IP leaking into the AppHeader node-info slot when the bridge has no local device.
- #3141 fix(meshcore): preserve LPP channel byte in remote telemetry rows (#3139)
- #3140 fix(dm): skip PKI flag when `keyMismatchDetected` — firmware may lack the key after a purge, so flagging would mark legitimate sessions as compromised.
- #3137 fix(unified): merge nodes across sources so labels show in the unified Nodes view (#3135) — since the composite-keyed `nodes` table holds one row per `(nodeNum, sourceId)`, a node heard on both an RF source (with NodeInfo) and an MQTT-bridged source (with only a transit packet, so `longName/shortName = null`) appeared in the unified view twice — once labeled, once as `Node <nodeNum>`. `getAllNodesAsync` now collapses per-source rows into one entry per `nodeNum` when no `sourceId` is supplied: the newest row by `lastHeard` wins, empty fields are back-filled from older rows, and `isFavorite`/`isIgnored`/`favoriteLocked` are OR'd across sources.

## Docs
- #3138 docs: reorganize site for easier discovery; remove dead links


## [4.6.3] - 2026-05-20

# MeshMonitor v4.6.3

Patch release focused on **MQTT-source permissions and map visibility**. The MQTT ingest path now stamps `node.channel` with the channel-database-encoded virtual channel id so the map filter can honor Virtual Channel Permissions, MeshCore contacts are persisted to the DB so the remote-telemetry scheduler can correctly classify repeater targets, unified messages keep tapback metadata across multi-source merges, the Users tab admin UI for MQTT sources is readable in both themes, and traceroute / neighbor-info endpoints are now channel-gated so non-admins can no longer see line segments rendered between coordinates of nodes they have no permission to view.

## Features
- #3108 feat(mqtt): route MQTT channel permissions through `channel_database` — bootstraps a passive `channel_database` row for every observed MQTT channel name, encodes `message.channel` and `traceroute.channel` as `CHANNEL_DB_OFFSET + dbId`, and routes the Users-tab admin UI to manage MQTT-source access via Virtual Channel Permissions instead of the slot-indexed `channel_0..7` grants (which collide across senders on a shared broker).

## Fixes
- #3105 fix(unified): preserve tapback metadata across MQTT ingest + cross-source merge — captures `emoji` and `replyId` on MQTT TEXT_MESSAGE_APP ingest, surfaces them from `channelDecryptionService`, and upgrades the unified-merge to prefer non-null values from any source so reactions stop flickering between rendering as emoji pills and as inline messages.
- #3107 fix(meshcore): persist contact advType to `meshcore_nodes` — the in-memory contact map was correct but never mirrored to SQL, so the remote-telemetry scheduler always read `advType=NULL` and routed every target through the legacy LPP-only path. Fixes #3092 for users with repeaters that don't anonymously answer LPP requests.
- #3109 fix(users): use Catppuccin variables for the MQTT permissions hint banner so it's readable in both light and dark themes.
- #3110 fix(mqtt): stamp `node.channel` on ingest, and channel-gate the traceroute and neighbor-info endpoints. Without the first half, the map filter fell back to `permissions[channel_0]` — a slot the #3108 UI hides for MQTT scopes — so non-admins couldn't see MQTT nodes regardless of what was granted. Without the second half, traceroute `routePositions` and neighbor-info enriched positions leaked enough coordinates for the frontend to render "floating lines" between hidden nodes.

## Docs
- #3106 docs(claude): drop the worktree restriction from CLAUDE.md.


## [4.6.2-1] - 2026-05-19

# MeshMonitor v4.6.2-1

Hotfix re-publishing the v4.6.2 multi-arch Docker manifest. The v4.6.2 build pipeline succeeded for `linux/amd64` and `linux/arm64` but failed on `linux/arm/v7` because `puppeteer@25.0.2` (bumped in #3071) attempts to download a Chrome browser binary during npm postinstall and Chrome has no armv7 build. No application-code changes.

## Fixes
- **Dockerfile.armv7**: set `PUPPETEER_SKIP_DOWNLOAD=true` before `npm install` so the postinstall doesn't try to fetch a non-existent armv7 Chrome binary. Puppeteer is a devDep used only in CI tests; runtime armv7 images don't need it.


## [4.6.2] - 2026-05-19

# MeshMonitor v4.6.2

Patch release focused on **MQTT ingest completeness** and channel-name UX. MQTT bridges and brokers now ingest the full set of Meshtastic portnums (text, telemetry, position, nodeinfo, traceroute, neighbor info, paxcounter, store-and-forward) with proper per-source attribution and server-side channel decryption — receptions of the same mesh packet on TCP and MQTT now dedup into a single Unified Messages entry with all sources listed. Empty-named slot 0 on a source now displays as the modem preset's firmware label (`MediumFast`, `LongFast`, etc.) instead of the synthetic `"Primary"`, matching what MQTT gateways publish under and collapsing the TCP and MQTT views of the same channel into one picker entry. The Channel Database is now genuinely global (PSKs apply to decryption across all sources), with the dead `sourceId` column dropped and the management UI moved from the per-source Channels tab to Global Settings. A Meshcore repeater-telemetry regression was fixed via `SendStatusReq` + guest-login fallback. The Desktop first-run flow no longer requires a Meshtastic IP.

## Features
- #3089 feat(mqtt): full source-scoped ingest with channel decryption and unified-view fixes — auto-bootstraps the LongFast PSK into `channel_database`, decrypts encrypted packets server-side, adds TRACEROUTE_APP / NEIGHBORINFO_APP / PAXCOUNTER_APP / STORE_FORWARD_APP handlers, pre-seeds the geo-membership cache with trusted local-mesh nodes and in-bbox positions, fixes telemetry source attribution in `/api/unified/telemetry`, and aligns MQTT message row IDs with the TCP convention so cross-source dedup collapses TCP + MQTT receptions of the same packet into one Unified Messages entry.
- #3093 feat(channels): apply modem-preset display name to per-source channels view — `transformChannel` now emits a `displayName` field that uses the source's persisted `lora.preset` for empty-name slot 0 (firmware-spec label `MediumFast` / `LongFast` / etc.), falling back to `"Primary"` only when no preset is known. Channels tab + Source Channels view now show the same label MQTT gateways publish under.
- #3088 feat(desktop): remove Meshtastic IP requirement from first-run setup

## Fixes
- #3086 fix: clear recovery message on SQLITE_CORRUPT migration failure
- #3094 fix(meshcore): repeater telemetry via SendStatusReq + guest-login fallback

## Refactors
- #3091 refactor(channel-db): drop dead sourceId column (migration 063) and move UI to Global Settings — channel_database PSKs were already global (decryption tries every enabled row regardless of source), so the per-row sourceId was misleading dead weight. Drops the column, removes the Channels-tab UI entry point, and surfaces management under Global Settings.

## Dependencies
- #3069 chore(deps): bump lucide-react from 1.14.0 to 1.16.0
- #3070 chore(deps): bump protobufjs from 8.2.0 to 8.3.0
- #3072 chore(deps): bump better-sqlite3 from 12.9.0 to 12.10.0
- #3071 chore(deps-dev): bump puppeteer from 24.43.0 to 25.0.2

## Docs
- #3090 docs: refresh CLAUDE.md, README, CHANGELOG for 4.6.1 accuracy


## [4.6.1] - 2026-05-18

# MeshMonitor v4.6.1

Patch release focused on Meshcore protocol stability, MQTT source resilience, and test infrastructure. The Meshcore integration gained telemetry graphs in the DM contact-detail pane, correct DeviceInfo decoding for nodes that pack a NUL-separated remainder, and a layout fix so MeshCorePage fills the dashboard shell. On the MQTT side, the source editor now preserves saved passwords when the field is left blank, broker ACL restrictions are detected and surfaced to the user, and mqtt_bridge sources gained a Prune Outside ROI maintenance action. The hardware system-test suite was stabilized and moved to a manually-triggered (`system-test` label or `workflow_dispatch`) workflow after the Test 14 HTTP 500 flake was root-caused to TCP-1-client firmware session takeover, not a code regression. Dependency groups were bumped in lockstep.

## Features
- #3077 feat(meshcore): render telemetry graphs in DM contact-detail pane
- #3078 feat(mqtt): detect broker ACL restrictions and surface to user
- #3079 feat(sources): add Prune Outside ROI action for mqtt_bridge sources

## Bug Fixes
- #3076 fix(mqtt-source): preserve saved password on edit when field is blank
- #3080 fix(meshcore): make MeshCorePage fill the dashboard shell height
- #3081 fix(meshcore): split NUL-separated DeviceInfo remainder for Info panel

## Testing & CI
- #3082 test(system): stabilize hardware test suite and make it manually-triggered

## Dependencies
- #3068 chore(deps): bump the production-dependencies group with 13 updates
- #3067 chore(deps-dev): bump the development-dependencies group with 3 updates
- #3073 chore(deps-dev): bump tsx from 4.21.0 to 4.22.1
- #3075 chore(deps-dev): bump the development-dependencies group across 1 directory with 2 updates

## Release
- #3083 chore(release): bump version to 4.6.1

## Issues Resolved
- #3046 [SUPPORT] meshmonitor.org: creating an Embed Profile not consistent with the latest version
- #3003 Feature: Built-in MQTT broker/proxy with topic and geographic filtering
- #2804 [BUG] 4.0.0-beta1 — node seen on traceroute but not in list
- #2582 [FEAT] Support for multiple MQTT Upstream Brokers

## Upgrade Notes
No breaking changes. Standard patch upgrade — pull the new image / chart and restart.

**Full Changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.6.0...v4.6.1

## [4.6.0] - 2026-05-18

# MeshMonitor v4.6.0

## Summary

MeshMonitor 4.6 introduces the **embedded MQTT broker** — a built-in MQTT server that bridges packets bidirectionally between Meshtastic sources, with optional geographic bounding-box filtering for incoming MQTT traffic. The bridge gains an interactive map editor for drawing the bbox visually and a smart initial-bbox heuristic that seeds the filter from your already-detected node positions. The MeshCore stack closes several gaps: channel and DM messages now persist to the database (so history survives restarts), the TCP-transport default port is fixed, and the channels view picks up a CRUD UI for create/edit/delete. The Meshtastic neighbor-info display is fixed for multi-source deployments — the frontend now correctly scopes the fetch to the active source, and the backend defensively refreshes `lastHeard` on `MyNodeInfo` and `configComplete` so the freshness filter doesn't drop entries from the local node mid-session. MeshCore radio parameters are no longer corrupted on save: the native backend now correctly scales between UI MHz/kHz and the wire-format kHz/Hz integers the meshcore.js library expects. Desktop bundle improvements: fresh installs no longer auto-create a phantom Meshtastic source against the old `192.168.1.100` placeholder when only MeshCore companions are configured, and MeshCore connect errors now surface a real diagnostic instead of `undefined`. The auto-upgrade watchdog health-check timeout grows from 120s to 600s (configurable via env var) so larger DBs on ARM-class hardware don't flap during boot. The API gains a server-side fix for duplicate packets reported by multi-source consumers. CI now fails fast on the first failing system test, and a `MESHTASTIC_NODE_PORT` synonym is now honoured on fresh installs alongside `MESHTASTIC_TCP_PORT`.

## Features

- **Embedded MQTT broker + bidirectional bridges** — #3053
- **MQTT bridge: `mqttClientProxyMessage` to the embedded broker** — #3054 (follow-up to #3003)
- **MQTT bridge: interactive map editor for the filter geographic bounding box** — #3064
- **MQTT bridge: seed bbox from detected node positions on first enable** — #3066

## Bug Fixes

- **Neighbor info missing in UI:** scope the frontend fetch to the current source + defensively refresh local-node `lastHeard` on `MyNodeInfo` / `configComplete` — #3049 (fixes #3025)
- **MeshCore radio parameters can't be saved:** scale between UI MHz/kHz and wire-format kHz/Hz integers in the native backend — #3050 (fixes #3048)
- **API: duplicate packets** in `/api/packet-logs` for multi-source deployments — #3052 (fixes #3051)
- **MeshCore:** persist channel + DM messages to the DB; fix TCP-transport default port — #3058 (fixes #3057)
- **Auto-upgrade watchdog:** raise health-check timeout to 600s and make it configurable via env var — #3056 (fixes #3055)
- **MESHTASTIC_NODE_PORT env var** not respected on fresh installs — #3062 (fixes #3061)
- **Desktop:** stop creating a phantom Meshtastic source on MeshCore-only installs; surface a real MeshCore connect error instead of `undefined` — #3065
- **UI:** drop the "(USB)" suffix from the MeshCore source-type label — #3043

## CI / DevOps

- **System tests:** fail-fast on first failing test, drop retry attempt — #3060

## Docs

- **Embedded MQTT broker** — configurator option, feature documentation, blog post — #3063

## Issues Resolved

- #2600 — [FEAT] More Meshcore support
- #3025 — [BUG] Meshtastic NeighborInfo: response received but not shown in UI
- #3048 — [BUG] Meshcore shows wrong radio parameters and can't be updated
- #3051 — [BUG] API: duplicate packets
- #3055 — Auto-upgrade watchdog 120s health-check timeout too short for large-DB instances on slow ARM hardware
- #3057 — [MeshCore] MeshCore, channels and persistence
- #3061 — [BUG] `MESHTASTIC_NODE_PORT` not respected

## Upgrade Notes

**Desktop bundle behaviour change (#3065).** Fresh installs that don't set `MESHTASTIC_NODE_IP` in the environment now create the auto-default Meshtastic source as **`enabled=0`** instead of `enabled=1`. Users upgrading from 4.5.x desktop builds keep their existing sources as-is, but a fresh install / fresh DB will require explicitly enabling the Meshtastic source via the **Sources** page. Docker users who set `MESHTASTIC_NODE_IP` themselves are unaffected.

**Embedded MQTT broker (#3053)** is opt-in. Existing installs without an MQTT broker source configured see no behaviour change.

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.5.2...v4.6.0


## [4.5.2] - 2026-05-16

# MeshMonitor v4.5.2 — MeshCore Channel Support

A focused follow-up to **v4.5.1 — MeshCore TCP Support** that closes the last big gap in the MeshCore subsystem: **end-to-end channel management** from the MeshMonitor UI. Connect a MeshCore Companion and MeshMonitor now reads the device's channel list on connect, displays each channel as its own tab in the MeshCore page with the sent/received messages segregated correctly, and exposes a per-source Configuration UI to add, rename, regenerate the AES-128 secret of, or delete channels — every write goes to the device first and the local mirror is reconciled afterwards. The new send path is channel-idx aware so a message typed in any tab actually reaches that channel instead of falling back to slot 0. Several rough edges from initial real-hardware testing are also smoothed over: the firmware's MAX_CHANNELS placeholders (typically 40 on Companion builds) are filtered out so you only see configured slots, stale empty rows from earlier syncs are auto-cleaned, the DM-view sidebar excludes the channel pseudo-pubkeys and the local node, and the route layer now talks to the correct MeshCore manager registry instead of silently falling back to the Meshtastic singleton. On the Meshtastic side, a long-standing map issue is fixed: per-node position-accuracy boxes now reflect each sending node's own `precision_bits` instead of the local node's channel setting. The release also flips the changelog links to open in a new tab so a context-switch doesn't blow away the page.

## ✨ Features

- [#3034](https://github.com/Yeraze/meshmonitor/pull/3034) — **MeshCore channel CRUD + connect-time sync (phase 1/3)**. `MeshCoreManager` exposes `listChannels` / `setChannel` / `deleteChannel` and mirrors the device's channel list into the shared `channels` table on every connect. AES-128 secrets are stored base64-encoded in the existing `psk` column; `cleanupInvalidChannels` is source-type-aware so MeshCore's higher channel indices survive cleanup.
- [#3038](https://github.com/Yeraze/meshmonitor/pull/3038) — **Display device channels in MeshCoreChannelsView (phase 2/3)**. The hardcoded single "Public" entry is replaced by one tab per device-reported channel. Per-channel filter handles both received and locally-sent messages; the manager's `sendMessage` and the `/api/meshcore/messages/send` route both grew an optional `channelIdx` so non-channel-0 sends actually go to the right channel.
- [#3039](https://github.com/Yeraze/meshmonitor/pull/3039) — **Channel create / edit / delete UI (phase 3/3)**. New `MeshCoreChannelsConfigSection` mounted inside `MeshCoreConfigurationView`. Add channel (auto-assigns the lowest free idx, seeds a 16-byte random secret via `crypto.getRandomValues`), edit, regenerate-secret, and delete. Secret displayed as hex with masked-by-default show/copy toggles. Backend `PUT/DELETE /api/channels/:id` routes are source-type-aware — MeshCore drops the 0-7 cap, widens name to 31 bytes, and routes the write through the manager.

## 🐛 Bug Fixes

- [#3033](https://github.com/Yeraze/meshmonitor/pull/3033) — **Per-node position precision boxes**. Map accuracy boxes now use each sending node's own `precision_bits` instead of the local MeshMonitor node's channel setting. Removed the local-channel fallback in both the Position and NodeInfo handlers, plus the "smart upgrade/downgrade" logic that was holding onto a stored higher precision for up to 12 hours and refusing legitimate downgrades. Closes [#3030](https://github.com/Yeraze/meshmonitor/issues/3030).
- [#3040](https://github.com/Yeraze/meshmonitor/pull/3040) — **MeshCore channels post-deploy polish**. Filters out empty slots so the firmware's MAX_CHANNELS (typically 40 on Companion builds) doesn't leak placeholder rows into the UI; the next sync after upgrade auto-cleans existing leaked rows from the DB. Fixes the route layer to pull the MeshCore manager from the correct `meshcoreManagerRegistry` instead of the Meshtastic fallback (was producing `mcManager.setChannel is not a function`). DM-view sidebar now filters out the `channel-N` synthetic pubkeys and the locally-connected node.

## 🪟 UX

- [#3037](https://github.com/Yeraze/meshmonitor/pull/3037) — **Changelog links open in a new tab** so clicking through doesn't unload the page. Closes [#3035](https://github.com/Yeraze/meshmonitor/issues/3035).

## ⬆️ Upgrade Notes

- **No migrations.** The MeshCore channels feature reuses the existing `channels` table — Meshtastic-only columns (`role`, `uplinkEnabled`, `downlinkEnabled`, `positionPrecision`) stay null for MeshCore rows.
- **Existing MeshCore installs:** after upgrade, the next connect-time sync will run the new reconcile pass and automatically remove the 38-or-so empty placeholder rows that older builds wrote to the `channels` table. No manual cleanup needed.
- **Position accuracy boxes** will start reflecting each remote node's actual `precision_bits`. If you had previously seen all boxes mirror your local node's setting, that was the old smart upgrade/downgrade behavior holding stale precision; the new packets will repopulate within minutes.
- **API change (additive):** `PUT/DELETE /api/channels/:id` accept higher channel IDs (>7) when the target source is MeshCore. The Meshtastic 0-7 cap is unchanged.

## Issues Resolved

- [#3030](https://github.com/Yeraze/meshmonitor/issues/3030) — Position accuracy boxes wrong size
- [#3035](https://github.com/Yeraze/meshmonitor/issues/3035) — Open changelog links in new tab

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.5.1...v4.5.2

## [4.5.1] - 2026-05-15

# MeshMonitor v4.5.1 — MeshCore TCP Support

A focused follow-up to **v4.5.0 — MeshCore Levels Up**, closing the last two big gaps called out in the 4.5 announcement: **TCP transport for MeshCore Companions from the UI**, and a **native JavaScript MeshCore backend** that replaces the Python bridge entirely. TCP-attached Companions (esp-link, ser2net, or native TCP firmware) are now added through the same Sources sidebar flow as everything else — no env-var bootstrap, no container restart. The new in-process [`meshcore.js`](https://github.com/Yeraze/meshcore.js) integration removes the Python sidecar from the container, cutting startup time, memory footprint, and a whole class of cross-process serialization bugs. Two small bugs from 4.5 are also fixed: a MeshCore TCP source that wouldn't appear in the source list and a Meshtastic NeighborInfo link that disappeared when the neighbor row had a NULL `lastHeard` despite a fresh NI report.

## ✨ Features

- [#3027](https://github.com/Yeraze/meshmonitor/pull/3027) — **MeshCore TCP transport from the UI**. The Sources sidebar now offers USB **and** TCP for MeshCore Companions (default port `4403`); works with esp-link, ser2net, or any native TCP-capable MeshCore firmware. Closes [#3028](https://github.com/Yeraze/meshmonitor/issues/3028).
- [#3029](https://github.com/Yeraze/meshmonitor/pull/3029) — **Native JavaScript MeshCore backend**. Initial port of the MeshCore protocol layer onto [`meshcore.js`](https://github.com/Yeraze/meshcore.js), running in-process inside the Node server.
- [#3031](https://github.com/Yeraze/meshmonitor/pull/3031) — **Python bridge and 3.x addon removed**. The native JS backend is now the only path; the Python sidecar process, its requirements, and the legacy 3.x firmware addon are gone.

## 🐛 Bug Fixes

- [#3026](https://github.com/Yeraze/meshmonitor/pull/3026) — **NeighborInfo links survive NULL `lastHeard`**. When a neighbor row has no `lastHeard` but the NeighborInfo report itself is fresh, the link is now kept in the topology view instead of being filtered out. Closes [#3025](https://github.com/Yeraze/meshmonitor/issues/3025).

## 📝 Documentation

- [#3032](https://github.com/Yeraze/meshmonitor/pull/3032) — **MeshCore TCP transport documentation** added to the [MeshCore feature page](https://meshmonitor.org/features/meshcore#tcp-transport), covering host/port form fields, common deployment patterns (native TCP firmware / `ser2net` / `esp-link`), container-networking guidance, and updated USB-vs-TCP troubleshooting.

## 🧹 Architecture

The MeshCore subsystem is now considerably simpler:

- **One process** — the entire MeshCore stack (companion protocol, channel/contact state, telemetry collection) runs inside the Node server. No more Python sidecar to coordinate with, no more cross-process JSON shuttling.
- **Two transports for Companions** — USB serial and TCP, both wired through the same per-source manager registry that handles Meshtastic sources. Hot connect/disconnect, source create/update/delete, no container restart for any of it.
- **Repeater path unchanged** — Repeater is still USB-only and still uses the direct-serial text CLI path.

## ⬆️ Upgrade Notes

- **No migrations.** Database schema is unchanged from 4.5.0.
- **Python is no longer required.** If you maintain a custom image or compose override that mounted Python deps for the MeshCore bridge, you can drop them.
- **MeshCore env-var bootstrap stays removed.** The `MESHCORE_*` env vars that 3.x used were already gone in 4.5.0; configure MeshCore sources from the Sources sidebar.

## Issues Resolved

- [#3028](https://github.com/Yeraze/meshmonitor/issues/3028) — TCP/WiFi MeshCore source not showing in source list
- [#3025](https://github.com/Yeraze/meshmonitor/issues/3025) — Meshtastic NeighborInfo response received but not shown in UI

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.5.0...v4.5.1

## [4.5.0] - 2026-05-15

MeshCore graduates from "experimental tab" to **first-class source** in MeshMonitor. It sits in the dashboard sidebar next to your Meshtastic nodes, has its own per-source permissions, its own multi-pane page, its own telemetry pipeline, and contributes contacts to the unified dashboard map. The 4.5 UI source-add flow is **USB-only** for MeshCore (Companion or Repeater); TCP-connected companions still work via the legacy env-var bootstrap path.

## Source model

- **Per-source MeshCore managers** — each MeshCore device is its own source row, manageable from the Sources sidebar with no container restart (#3005, #3014)
- **Permissions, expanded** — the legacy global ` + "`meshcore`" + ` permission is gone; migration 058 expanded every grant into the per-source **sourcey** set (connection, configuration, nodes, messages)
- **Composite primary key** on ` + "`meshcore_nodes`" + ` (sourceId, publicKey) — same device under two sources is tracked independently (#3023)

## Dashboard + map

- **Styled source cards** matching the Meshtastic visual vocabulary (#3016)
- **Unified dashboard map** enumerates every MeshCore source and renders contacts with valid coordinates (#3015)

## MeshCore page

- **Multi-pane redesign** — Nodes / Channels / Direct Messages / Configuration / Node Info (#3005)
- **Contact-detail panel** below each DM thread — hops, RSSI/SNR, last heard, position, full public key (#3017)
- **UI permission gating** — write controls dim and explain themselves for read-only users (#3019)
- **Visual alignment** with Meshtastic Info / Channels / Nodes rows (#3021)

## Telemetry

- **Local-node telemetry** — background poller samples ` + "`GetStats core/radio/packets`" + `, ` + "`GetDeviceTime`" + `, ` + "`DeviceQuery`" + ` every 5 minutes (configurable, on-device, no RF) writing batched ` + "`mc_*`" + ` rows into the shared telemetry table (#3020)
- **Node Info page** graphing across 1h / 6h / 24h / 3d / 7d ranges
- **Telemetry-mode toggles** — device-side base / loc / env classes from the Configuration view (#3018)
- **Per-node remote telemetry retrieval** — scheduled ` + "`req_telemetry_sync`" + ` pulls with a per-node interval, gated by a shared 60-second cross-mesh throttle, with decoded LPP values written into the telemetry store (#3022)

## Configuration

- **Radio preset selector** from the official MeshCore preset list, with a Custom fallback (#3015)
- **Persistent radio params** — bridge propagates device-side errors instead of silently returning success
- **Staged edits no longer revert** during live push updates
- **Location configuration** + advert-location policy
- **Channel-message senders** extracted from the ` + "`\"Name: body\"`" + ` prefix and shown separately

## Still Early

MeshCore in MeshMonitor remains **new and basic**. Known gaps:

- **Repeater / Room Server parity** trails Companion — local-telemetry poller, remote-telemetry scheduler, and telemetry-mode toggles all need a Companion on the source side
- **TCP MeshCore via the UI** isn't shipped — TCP companions are env-var bootstrap only in 4.5
- **No MeshCore remote-admin** equivalent
- **No scheduler integrations** for auto-responder / auto-announce / auto-traceroute (primitives wired, user-facing features next)
- **Minimal MeshCore notifications** — apprise and push aren't first-class
- **No MeshCore-specific map affordances** yet
- **MQTT source type** still planned

The plan is incremental — one or two MeshCore features per release, keep aligning the UI vocabulary with Meshtastic, gradually close the parity gap.

---

📖 [Updated MeshCore docs](https://meshmonitor.org/features/meshcore) · 📝 [Full 4.5 blog post](https://meshmonitor.org/blog/2026-05-14-meshcore-4-5)

## [4.3.2] - 2026-05-12

Patch release rolling up fixes landed since 4.3.1.

## Fixes
- #3001 fix(firmware): keep uploadPhase on error so half-flash detection works (no more false-positive half-flash markers from commit-OK ECONNRESET)
- #2998 chore: remove legacy /api/nodes/security-issues endpoint
- #2997 fix(sourcey): scope purgeAllNodes / purgeAllTelemetry by sourceId
- #2992 feat(embed): add showTraceroutes toggle to embed profiles
- #2981 fix(firmware): scope OTA gateway IP to the active source
- #2989 fix(sourcey): scope telemetry types and localNodeNum by sourceId
- #2986 fix(auth): mount optionalAuth() in front of permission-gated router
- #2983 fix(security): allowlist tables and validate column names in SQLite
- #2982 fix: replace hasPermission non-null assertions with null-safe guards
- #2980 fix(security): gate legacy /api/nodes/security-issues with security:read
- #2978 fix(security): block message search when user has zero channel permissions
- #2977 fix(security): gate /api/traceroutes/history with traceroute:read
- #2976 fix(lxc): align LXC template Node version with runtime
- #2975 refactor(audit): gate cleanup with requireAdmin instead of redundant checks

## Refactors / Internals
- refactor(sourcey): extract resolveSourceManager helper, retire 65 inline lookups
- refactor(backup): unify SQLite path with Drizzle misc repository
- chore(eslint): close `const db = …; db.prepare()` escape hatch in no-raw-sql

## Docs / i18n
- #2979 docs: add MeshMonitor Chat for iOS to Third-Party Clients
- #2874 Translations update from Hosted Weblate
- i18n: add `source.status_disconnected` key across locales

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v4.3.1...v4.3.2


## [4.3.1] - 2026-05-11

Patch release rolling up fixes and small features landed since 4.3.0.

## Features
- #2974 feat(waypoints): scheduled rebroadcast with global airtime floor
- #2960 feat(dashboard): "More..." entry in Add Widget menu with telemetry help

## Fixes
- fix(firmware): harden OTA update — timeouts, cancel guard, async orchestration, retry widening, half-flash detection (073oa8b2)
- #2956 fix: don't record 0-hop telemetry when hop_start is unset
- #2953 fix(channels): expose PSK to authorized writers so config UI works

## Dependencies
- protobufjs 8.0.3 → 8.2.0 (#2968)
- archiver 7.0.1 → 8.0.0 (#2964)
- react-router-dom 7.14.2 → 7.15.0 (#2967)
- i18next-http-backend 3.0.6 → 4.0.0 (#2970)
- vite-plugin-pwa 1.2.0 → 1.3.0 (#2969)
- puppeteer 24.42.0 → 24.43.0 (#2965)
- @eslint/compat 2.0.5 → 2.1.0 (#2966)
- production-dependencies group, 7 updates (#2963)
- @types/node (#2961)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v4.3.0...v4.3.1

## [4.3.0] - 2026-05-10

# MeshMonitor v4.3.0 — Waypoints

This minor release introduces **Waypoints** as a first-class data type alongside nodes, messages, and telemetry. MeshMonitor now stores every WAYPOINT_APP packet per source, renders them on both the per-source dashboard map and Map Analysis using each waypoint's emoji as its icon, and lets users with the new `waypoints:write` permission create, edit, and delete waypoints in place from the Map Features panel — broadcasting the result back to the mesh. A daily maintenance sweep handles expiry (with `expire_at = 0` correctly treated as "no expiration"), and the existing source-scoped WebSocket fan-out delivers `waypoint:upserted` / `:deleted` / `:expired` events in real time. Migrations 053–055 add the per-source `waypoints` table and seed the new `waypoints:read|write` permissions for every user that already had matching `messages` grants. Beyond Waypoints, the release adds Tile Selection / Legend visibility toggles to the Map Features panel, fixes a dashboard bug where the active tileset wasn't applied on load, corrects the channel encryption label for unencrypted and shorthand PSKs, irons out several mobile-browser interface issues, and bootstraps the very first OIDC user as an admin so SSO-only deployments can complete onboarding.

## ✨ Features

- **Waypoints — basic support** ([#2936](https://github.com/Yeraze/meshmonitor/issues/2936) / [#2938](https://github.com/Yeraze/meshmonitor/pull/2938)) — per-source `waypoints` table (migration 053), `WAYPOINT_APP` dispatch + broadcast/delete-tombstone helpers, `/api/sources/:id/waypoints` (GET/POST/PATCH/DELETE) gated by new `waypoints:read|write` permission, `useWaypoints` hook with WS-cache invalidation, `WaypointsLayer` for Map Analysis, daily expire sweep with grace window. Permission seeding via migrations 054/055 clones each user's per-source `messages` grants.
- **Waypoints — authoring UI** ([#2942](https://github.com/Yeraze/meshmonitor/pull/2942)) — in-place create/edit/delete on the per-source dashboard map. Map-click and right-click placement modes (crosshair cursor, ESC to cancel), emoji icon picker with VS-16 forcing, optional expiry, lock-to-self checkbox; popup actions (Edit / Delete) gated by `canEdit` / `canDelete` and suppressed for waypoints locked to other nodes. Create button lives inside the Map Features dropdown.
- **Map Features: Tile Selection + Legend visibility toggles** ([#2945](https://github.com/Yeraze/meshmonitor/pull/2945)) — adds two toggles to the Map Features panel that hide the bottom-center tileset picker and the SNR legend, persisted per-user.

## 🐛 Bug Fixes

- **fix:** map tileset selection not applying on dashboard ([#2948](https://github.com/Yeraze/meshmonitor/pull/2948))
- **fix(mobile):** mobile browser interface fixes ([#2946](https://github.com/Yeraze/meshmonitor/pull/2946) / [#2940](https://github.com/Yeraze/meshmonitor/issues/2940))
- **fix:** correct channel encryption label for unencrypted and shorthand PSKs ([#2944](https://github.com/Yeraze/meshmonitor/pull/2944) / [#2939](https://github.com/Yeraze/meshmonitor/issues/2939))
- **fix(auth):** bootstrap first OIDC user as admin ([#2937](https://github.com/Yeraze/meshmonitor/pull/2937) / [#2749](https://github.com/Yeraze/meshmonitor/issues/2749))

## 📚 Documentation

- New **Waypoints** feature page in the docs site, plus a Waypoints sub-section in the Maps overview. Version-Highlights nav sections were retired and their pages folded into the regular Features sidebar.
- **docs:** add Canadaverse Mesh to the Site Gallery ([#2943](https://github.com/Yeraze/meshmonitor/pull/2943))

## ⚙️ Release

- **chore(release):** bump version to 4.3.0 ([#2949](https://github.com/Yeraze/meshmonitor/pull/2949))

## ⚠️ Known follow-ups

- Waypoint **rebroadcast scheduler** is not yet wired. The `rebroadcast_interval_s` column is persisted and accepted by the API, but no timer fires it — owned waypoints are broadcast once on save. Tracked under [#2936](https://github.com/Yeraze/meshmonitor/issues/2936).
- **Automation hooks** for the waypoint message type are not yet available — Auto-Responders and Geofence Triggers do not currently match on waypoint events.

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.2.3...v4.3.0


## [4.2.3] - 2026-05-08

# MeshMonitor v4.2.3

A maintenance release focused on the messages experience and the multi-source traceroute view.

## Summary

This release fixes three message-system bugs that surfaced together on multi-source SQLite deployments: infinite scrollback on a freshly-loaded channel didn't fire on the first scroll, unread counts leaked across sources so badges stayed lit for messages the active source couldn't display, and SQLite's mark-as-read silently no-op'd when a stale read row from an earlier session blocked the insert. A traceroute coloring bug (#2931) where a single UDP/MQTT bridge node forced the entire route to render as dashed IP is fixed; only the actual IP hops are now styled that way. The auto-responder no longer triple-sends when the target's ACK arrives late, and the notification chime no longer fires on incoming traceroute responses cached in the WebSocket buffer. Desktop builds now resolve the script interpreter from PATH so Tauri-launched bash scripts work on machines without `/bin/bash`. Internally, the Claude-agent documentation under `.claude/` and `docs/` was consolidated for the 4.x architecture: completed planning docs were removed and `CLAUDE.md` rewritten with the multi-source registry, source-scoped query convention, and the current 52-migration registry up front.

## Bug Fixes

- **fix(messages):** infinite scroll-up firing with stale offset on first scroll (#2930)
- **fix(messages):** unread-count scoping + stuck mark-as-read on SQLite (#2932)
- **fix(traceroute):** stop cascading IP-style across radio segments (#2935) — closes #2931
- **fix(notifications):** skip traceroute messages in WS cache to stop spurious chime (#2929)
- **fix(auto-responder):** prevent triple-send when target ACK arrives late (#2928)
- **fix(scripts):** resolve interpreter from PATH in desktop builds (#2926)

## Documentation

- **chore(docs):** consolidate Claude-agent guidance for 4.x; drop shipped plans (#2933)

## Release

- **chore(release):** bump version to 4.2.3 (#2934)

## Issues Resolved

- #2931 — [BUG] drawing a route trace

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.2.2...v4.2.3

## [4.2.2] - 2026-05-06

# MeshMonitor v4.2.2

**Security update + multi-source bug fixes.** This release patches the **MM-SEC-5/6/7/8 follow-on advisory** (four authorization issues uncovered in a follow-up audit to the v4.2.1 disclosure), introduces an **admin-configurable Default Landing Page**, and fixes several multi-source routing bugs from the 4.0/4.2 line. The most severe finding (MM-SEC-5) leaked the local node's PKI **private key** to any logged-in user, and MM-SEC-6/7 exposed channel **PSKs** through endpoints missed by the v4.2.1 patches. **All MeshMonitor 4.x deployments should upgrade.** Operators of multi-tenant or untrusted-user installations should also rotate their local node's PKI key, any exposed channel PSKs, and any source credentials that non-admin users may have read.

> **Action Required**
> - Rotate your local node's PKI private key if untrusted users had login access on 4.2.1 or earlier.
> - Rotate any channel PSKs that were exposed.
> - Rotate any source credentials (`password` / `apiKey`) that may have been read by non-admin users.
> - Full advisory: [`docs/security/SECURITY_ADVISORY.md`](https://github.com/Yeraze/meshmonitor/blob/main/docs/security/SECURITY_ADVISORY.md)

## Security

- **MM-SEC-5/6/7/8 follow-on advisory** — Four authorization fixes, including a high-severity PKI private-key disclosure, two PSK leak channels missed by the MM-SEC-2 patch, and a source credential leak. ([#2915](https://github.com/Yeraze/meshmonitor/pull/2915))

## Features

- **Admin-configurable Default Landing Page** — Choose what users see at the root URL: the unified multi-source dashboard (default) or any single configured source. Lives under **Settings → Appearance**, admin-only. ([#2921](https://github.com/Yeraze/meshmonitor/pull/2921), closes [#2917](https://github.com/Yeraze/meshmonitor/issues/2917))

## Bug Fixes

- **Multi-source: Exchange Node Info / Position / Neighbor Info** — These actions now route through the source the user selected instead of always going through the default. ([#2916](https://github.com/Yeraze/meshmonitor/pull/2916), closes [#2911](https://github.com/Yeraze/meshmonitor/issues/2911))
- **Auto Traceroute checkbox** — Now hydrates from the per-source value instead of a stale global, so the toggle reflects what's actually configured on each source. ([#2918](https://github.com/Yeraze/meshmonitor/pull/2918), closes [#2914](https://github.com/Yeraze/meshmonitor/issues/2914))
- **Node position override** — Writes to the live source row instead of the legacy `default` row, so manual coordinate overrides actually render. ([#2913](https://github.com/Yeraze/meshmonitor/pull/2913), closes [#2902](https://github.com/Yeraze/meshmonitor/issues/2902))
- **Auto-upgrade sidecar** — Clears the stale `.upgrade-status` file before triggering a new upgrade, preventing the watchdog from looping on stale state. ([#2920](https://github.com/Yeraze/meshmonitor/pull/2920))
- **Desktop x64 macOS DMG** — Now ships with x86_64 native binaries instead of accidentally bundling the arm64 `better_sqlite3.node`. ([#2912](https://github.com/Yeraze/meshmonitor/pull/2912), closes [#2901](https://github.com/Yeraze/meshmonitor/issues/2901))
- **Desktop script storage** — Honors `DATA_DIR` so desktop builds can persist user scripts in the configured data directory. ([#2919](https://github.com/Yeraze/meshmonitor/pull/2919))
- **`/api/scan-remote-admin`** — Handles empty request bodies cleanly instead of 500-ing. ([#2910](https://github.com/Yeraze/meshmonitor/pull/2910))

## Documentation

- New **Default Landing Page** section in [`docs/features/settings.md`](https://meshmonitor.org/features/settings#default-landing-page), linked from the Appearance section of [`docs/features/global-settings.md`](https://meshmonitor.org/features/global-settings). ([#2922](https://github.com/Yeraze/meshmonitor/pull/2922))

## Dependencies

- `lucide-react` 1.11.0 → 1.14.0 ([#2895](https://github.com/Yeraze/meshmonitor/pull/2895))
- `npm audit fix` cleared the `serialize-javascript` (high) and `ip-address` (moderate) advisory chains. The remaining 6 advisories are all dev-only `esbuild` via `drizzle-kit` / `vitepress` and have no production runtime exposure.

## Issues Resolved

- [#2901](https://github.com/Yeraze/meshmonitor/issues/2901) — [BUG] MeshMonitor-Desktop-4.2.0-x64.dmg bundles `better_sqlite3.node` as arm64 instead of x86_64
- [#2902](https://github.com/Yeraze/meshmonitor/issues/2902) — [BUG] Node position override saved to non-rendered source row
- [#2911](https://github.com/Yeraze/meshmonitor/issues/2911) — [BUG] 4.2.0 — Exchange Node Info / Position emitted from wrong node
- [#2914](https://github.com/Yeraze/meshmonitor/issues/2914) — [BUG] Auto Traceroute
- [#2917](https://github.com/Yeraze/meshmonitor/issues/2917) — [FEAT] Load Default Node

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.2.1...v4.2.2

## [4.2.1] - 2026-05-06

# MeshMonitor v4.2.1 — Security release

> **All 4.x deployments should upgrade.** This release fixes three high-severity authorization issues reachable by unauthenticated visitors under the standard public-viewer configuration, plus one medium-severity authenticated-user privilege escalation. See [SECURITY_ADVISORY.md](https://github.com/Yeraze/meshmonitor/blob/main/docs/security/SECURITY_ADVISORY.md) for full per-finding details.

## Summary

v4.2.1 is a focused security and stability release. It closes the **MM-SEC-1/2/3/4** advisory series reported by an external researcher: anonymous disclosure of the auto-generated VAPID private key via `GET /api/settings` (MM-SEC-1), anonymous disclosure of every channel's PSK via `GET /api/channels` and `/api/poll` (MM-SEC-2), anonymous disclosure of hidden-channel message content via `/api/poll` (MM-SEC-3), and authenticated-user privilege escalation across the channel-mutation endpoints (MM-SEC-4). Two adjacent fixes also land: a long-standing decode bug where empty channel names were silently dropped during channel-URL import (#2900), and admin-packet pacing during config import to work around a firmware-side timing race that started causing system-test flakiness on Meshtastic firmware v2.7.22 (#2903). A new regression test locks in the system-backup tarball's exclusion of `push_subscriptions`, `sessions`, and `backup_history` (#2908). All v4.x deployments should upgrade — operators who ran a public-viewer dashboard with `channel_0:read` granted to anonymous should rotate exposed PSKs after upgrading, since PSK disclosure cannot be undone retroactively.

## Security

- **MM-SEC-1 (High):** Strip secret keys (`vapid_private_key`, `securityDigestAppriseUrl`, `analyticsConfig`, plus a `*_private_key` / `*_secret` / `*_token` tail-pattern denylist) from `GET /api/settings` for non-admin callers ([#2904](https://github.com/Yeraze/meshmonitor/pull/2904))
- **MM-SEC-2 (High):** Stop returning `channel.psk` from `/api/channels`, `/api/channels/all`, and `/api/poll`. Hoist `transformChannel` to a shared module + per-row read permission check + new derived `pskSet: boolean` so callers can answer "is a PSK configured?" without seeing the key ([#2905](https://github.com/Yeraze/meshmonitor/pull/2905))
- **MM-SEC-3 (High):** Filter messages by per-channel read in `/api/poll`, `/api/messages`, and `/api/messages/unread-counts` so a caller with `channel_0:read` can no longer see hidden-channel message content ([#2906](https://github.com/Yeraze/meshmonitor/pull/2906))
- **MM-SEC-4 (Medium):** Per-channel write gate on `PUT/DELETE /api/channels/:id`, `/api/channels/:id/export`, `/api/channels/:slotId/import`, and `/api/channels/reorder` so a user with `channel_0:write` can no longer mutate any channel ([#2907](https://github.com/Yeraze/meshmonitor/pull/2907))
- **Coverage lock-in:** `BACKUP_TABLES` regression test asserts `push_subscriptions`, `sessions`, `backup_history` are never re-added to the system-backup tarball + operator-facing `SECURITY_ADVISORY.md` ([#2908](https://github.com/Yeraze/meshmonitor/pull/2908))

## Bug Fixes

- **Channel URL decode:** Preserve empty channel names instead of silently dropping them — fixes round-trip imports of channel-set URLs whose primary channel is unnamed ([#2900](https://github.com/Yeraze/meshmonitor/pull/2900))
- **Config import pacing:** Bump admin-packet inter-message delays from 500/300/500 ms to 2000/1000/1500 ms across `/channels/import-config`, `/channels/reorder`, and the local + remote `/admin/import-config` paths. Works around a firmware-side timing race in Meshtastic v2.7.22 where the first SetChannel admin packet after a tight BeginEditSettings was being silently dropped, causing intermittent CI failures ([#2903](https://github.com/Yeraze/meshmonitor/pull/2903))

## Upgrade notes

After upgrading, **rotate any channel PSKs** that were exposed while a public-viewer dashboard with `channel_0:read` was reachable. The PSK disclosure under MM-SEC-2 is the highest-impact finding because anyone who saved the keys before the patch can still decrypt mesh traffic captured at the time. The leak is irreversible — only key rotation closes it.

If you never set `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` via environment variables, also **rotate the auto-generated VAPID key**: delete the three `vapid_*` rows from the `settings` table and restart. Existing browser push subscriptions are invalidated — clients re-subscribe transparently on next visit.

The MM-SEC-4 fix tightens the per-channel write check from a static `channel_0:write` gate to a per-row check using the URL's actual `:id`. Users who previously relied on having only `channel_0:write` to manage every channel will now need explicit per-channel grants. Audit accounts and grant per-channel permissions as needed.

## Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v4.2.0...v4.2.1

## [4.2.0] - 2026-05-04

# MeshMonitor v4.2.0 — Analysis & Reports

This minor release introduces a brand-new global **Analysis & Reports** workspace with the first cross-source analytical report — **Solar Monitoring Analysis**. The report ports the proven detection algorithm from MeshManager to identify solar-powered nodes by scanning battery / voltage / INA-channel telemetry for the morning-low → afternoon-peak charging pattern, overlays the forecast.solar production curve on each candidate's chart, draws healthy-level reference lines, and projects multi-day battery state into the future to surface nodes predicted to drop below safe thresholds. Map Analysis gets several quality-of-life upgrades: a close button and live telemetry inside the marker detail pane, fixes to the SNR overlay (dedupe, clickability, scoping, coloring), and draggable Forward/Return path popups on traceroute results. Source status badges now reflect actual mesh activity for anonymous viewers via the unified status endpoint, alongside a new mesh-liveness badge that complements the link-state dot. The TrafficManagement module is realigned with the v2.7.23 protobuf schema, with firmware-side fixes folded in. Dependencies are bumped across the production and development trees.

## ✨ Features

- **Analysis & Reports workspace** ([#2898](https://github.com/Yeraze/meshmonitor/pull/2898)) — new `/reports` page linked from the dashboard sidebar; first report is the cross-source **Solar Monitoring Analysis** with auto-detection of solar-powered nodes, hourly solar production overlay, healthy-level reference lines (100/50/20% for batteries; 4.2/3.7/3.3 V for voltage), and an optional forecast simulation that projects battery state across the next several days using the forecast.solar production cache. New endpoints: `GET /api/analysis/solar-nodes` and `GET /api/analysis/solar-forecast`, both gated by per-source `nodes:read`.
- **Map Analysis: telemetry in detail pane + close button** ([#2890](https://github.com/Yeraze/meshmonitor/pull/2890), closes [#2885](https://github.com/Yeraze/meshmonitor/issues/2885))
- **Traceroute: draggable Forward/Return path popups** ([#2891](https://github.com/Yeraze/meshmonitor/pull/2891), closes [#2887](https://github.com/Yeraze/meshmonitor/issues/2887))
- **Protobufs v2.7.23 + TrafficManagement realign** ([#2897](https://github.com/Yeraze/meshmonitor/pull/2897), closes [#2729](https://github.com/Yeraze/meshmonitor/issues/2729)) — refreshes the bundled protobuf module to v2.7.23, realigns the TrafficManagement module config to match the new schema, and folds in firmware-side fixes.

## 🐛 Bug Fixes

- **Source status: real status badge for anonymous + mesh-activity badge** ([#2888](https://github.com/Yeraze/meshmonitor/pull/2888), closes [#2882](https://github.com/Yeraze/meshmonitor/issues/2882), [#2883](https://github.com/Yeraze/meshmonitor/issues/2883)) — anonymous viewers now see real source connectivity via the unified status endpoint; a complementary mesh-activity badge (live / partial / idle) reflects how recently nodes have been heard so a "Connected" gateway with stale nodes is no longer misleading.
- **Map Analysis: SNR overlay dedupe / click / scoping / coloring** ([#2889](https://github.com/Yeraze/meshmonitor/pull/2889), closes [#2884](https://github.com/Yeraze/meshmonitor/issues/2884))

## 📚 Documentation

- New `docs/features/analysis-reports.md` and "🆕 4.2 Highlights" Vitepress nav section
- Solar Monitoring page cross-links the new analysis report
- REST API reference now documents the two new `/api/analysis/*` endpoints
- README and homepage feature card updated to lead with the 4.2 highlight ([#2899](https://github.com/Yeraze/meshmonitor/pull/2899))

## 📦 Dependencies

- **Production deps** — 7-update group bump ([#2893](https://github.com/Yeraze/meshmonitor/pull/2893))
- **`globals`** 17.5.0 → 17.6.0 ([#2894](https://github.com/Yeraze/meshmonitor/pull/2894))
- **`@typescript-eslint/eslint-plugin`** 8.58.2 → 8.59.1 ([#2896](https://github.com/Yeraze/meshmonitor/pull/2896))
- **`eslint`** 10.2.1 → 10.3.0 ([#2892](https://github.com/Yeraze/meshmonitor/pull/2892))

## 📋 Issues Resolved

- [#2729](https://github.com/Yeraze/meshmonitor/issues/2729) — Realign TrafficManagement module config with v2.7.22 protobuf schema
- [#2864](https://github.com/Yeraze/meshmonitor/issues/2864) — Missing new map
- [#2882](https://github.com/Yeraze/meshmonitor/issues/2882) — Anonymous user cannot access Unified source telemetry
- [#2883](https://github.com/Yeraze/meshmonitor/issues/2883) — Source status badges do not reflect actual node connection state
- [#2884](https://github.com/Yeraze/meshmonitor/issues/2884) — Map Analysis: SNR Overlay shows duplicate markers, non-clickable dots
- [#2885](https://github.com/Yeraze/meshmonitor/issues/2885) — Map Analysis: show telemetry data in marker details pane
- [#2886](https://github.com/Yeraze/meshmonitor/issues/2886) — Monitor current draw of the device that is connected
- [#2887](https://github.com/Yeraze/meshmonitor/issues/2887) — Free positioning of forward and return path info box

## ⬆️ Upgrade Notes

No breaking changes. The new `/api/analysis/solar-nodes` and `/api/analysis/solar-forecast` endpoints inherit the existing per-source `nodes:read` permission filter; admins see all enabled sources. The Reports page route is publicly addressable but data is always permission-scoped.

**Full changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.1.2...v4.2.0

## [4.1.2] - 2026-05-01

# MeshMonitor v4.1.2

This patch release hardens the auto-upgrade flow with a failure circuit breaker, fixes timezone handling in the Alpine runtime image by including `tzdata`, and resolves a PostgreSQL/MySQL coherency bug in the in-memory nodes cache. Two map-analysis improvements ship as well: a tileset selector overlay on the analysis canvas and a per-source filter for embed profiles. Tooling now uses exit-code-driven CI and release watchers to keep model context out of the polling loop. Translations refreshed from Hosted Weblate.

## Features
- **Embed profiles** — per-source filter on embed profiles (#2878)
- **Map analysis** — tileset selector overlay (#2877)

## Bug Fixes
- **Auto-upgrade** — circuit breaker halts repeated failure loops on docker-compose pinned images (#2879, closes #2871)
- **Docker** — install `tzdata` in Alpine runtime so timezone settings work (#2876, closes #2875)
- **Multi-DB** — keep PG/MySQL `nodesCache` coherent via NodesRepository hook (#2873)

## CI/DevOps
- Exit-code-driven CI/Release watchers + `/release-monitor` skill (#2870)

## Translations
- Translations update from Hosted Weblate (#2851)

## Issues Resolved
- #2871 — Auto-upgrade silently loops forever on docker-compose pinned images
- #2875 — Timezone not honored in Alpine runtime

## Upgrade Notes
No breaking changes. Standard upgrade path.

**Full changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.1.1...v4.1.2

## [4.1.1] - 2026-04-30

# MeshMonitor v4.1.1

Hotfix release for v4.1.0 addressing several user-reported regressions: an MQTT/IP hop labelling bug in traceroute, a virtual-node MQTT uplink that lost its primary-channel name, custom map-pin locations being overwritten by node telemetry, packet-log retention failing on PostgreSQL/MySQL, channel-database UI rejecting empty channel names, and notification-preference legacy-fallback ignoring saved `notify*` values. Map Analysis gains link/trail detail in the inspector and consistent pin styling. The tooling side adds exit-code-driven CI/release watcher scripts plus a `/release-monitor` skill, and the security docs now document the kernel CVE policy and Helm seccomp default.

## Bug Fixes

- Notifications: legacy preference fallback now honors saved `notify*` values — #2868 (closes #2867)
- Virtual node: synthesize a primary channel name from the modem preset for MQTT uplink — #2866
- Traceroute: stop labelling RF hops as MQTT/IP — #2862 (closes #2859)
- Map: preserve manual position override across WebSocket node updates — #2858 (closes #2847)
- Database: portable two-step delete for packet log retention — #2857 (closes #2846)
- Channels: allow empty channel names; render slot 0 as "Primary" when blank — #2856 (closes #2855)

## Features

- Map Analysis: shared pin style for node markers — #2865
- Map Analysis: show neighbor link and trail details in inspector — #2863

## Documentation

- Security: kernel CVE policy + Helm seccomp default — #2860

## CI / Tooling

- Exit-code-driven `watch-ci.sh` + `watch-release.sh` + `/release-monitor` skill — #2870
- Bump to 4.1.1 + News.json blurb — #2869

## Issues Resolved

- #2867 — Toggle audio notification for successful traceroute
- #2859 — 4.1.0 using MQTT even when disabled
- #2855 — Empty channel names rejected by Channel Database UI
- #2847 — Custom Location overwritten by node telemetry (`fixedPosition`)
- #2846 — Packet log retention delete portable across backends

## Upgrade Notes

No breaking changes or migrations. Standard upgrade.

**Full Changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.1.0...v4.1.1


## [4.1.0] - 2026-04-29

# MeshMonitor v4.1.0

## Summary

The headline feature of 4.1 is **Map Analysis** — a new cross-source visualization workspace for diagnosing mesh coverage, topology, and signal quality. Open it from the **Analysis** section of the dashboard sidebar (or `/analysis`) and you'll get a single Leaflet canvas with eight independent layers: node markers, traceroute paths colored by SNR, neighbor links, coverage heatmap, position trails, range rings, hop shading, and an SNR overlay. Lookback windows are configurable per layer (1h, 6h, 24h, 3d, 7d, 30d, all), a time slider scrubs sub-windows of the loaded data without refetching, and a right-side inspector mirrors the current selection. The workspace pulls from every source the viewer can read — silent per-source permission filtering, no new permission resource. Configuration is persisted per-browser to `localStorage` (versioned for future server-persisted promotion).

The release also adds an emoji picker to the message composer, a hardware-model pie chart on the Info tab, humanized clock-offset display on the Security panel, and an upgrade for the bundled PirateWeather auto-responder script to the v2 API. Position overrides set in the UI are now honored across every read-side surface (no more drift back to device-reported coordinates). Translations are refreshed from Weblate.

## Highlights

- **Map Analysis workspace** — eight cross-source visualization layers, time slider, inspector, and per-browser persistence ([#2849](https://github.com/Yeraze/meshmonitor/pull/2849))
- **Emoji picker** in compose inputs (closes [#2575](https://github.com/Yeraze/meshmonitor/issues/2575)) — [#2853](https://github.com/Yeraze/meshmonitor/pull/2853)
- **Hardware model pie chart** panel on the Info tab (closes [#2663](https://github.com/Yeraze/meshmonitor/issues/2663)) — [#2852](https://github.com/Yeraze/meshmonitor/pull/2852)

## Features

- feat(analysis): cross-source Map Analysis workspace ([#2849](https://github.com/Yeraze/meshmonitor/pull/2849))
- feat(messages): emoji picker button for compose inputs ([#2853](https://github.com/Yeraze/meshmonitor/pull/2853), closes [#2575](https://github.com/Yeraze/meshmonitor/issues/2575))
- feat(info): add hwModel pie chart panel ([#2852](https://github.com/Yeraze/meshmonitor/pull/2852), closes [#2663](https://github.com/Yeraze/meshmonitor/issues/2663))
- feat(scripts): update PirateWeatherADV to v2 ([#2850](https://github.com/Yeraze/meshmonitor/pull/2850), closes [#2728](https://github.com/Yeraze/meshmonitor/issues/2728))
- feat(security): humanize clock offset display ([#2845](https://github.com/Yeraze/meshmonitor/pull/2845))

## Bug Fixes

- Honor user-set position overrides across all read-side surfaces ([#2848](https://github.com/Yeraze/meshmonitor/pull/2848))

## Translations

- Translations update from Hosted Weblate ([#2802](https://github.com/Yeraze/meshmonitor/pull/2802))

## Documentation

- chore(release): bump to 4.1.0 + Map Analysis docs ([#2854](https://github.com/Yeraze/meshmonitor/pull/2854))

## Closed Issues

- [#2575](https://github.com/Yeraze/meshmonitor/issues/2575) — Add emoji picker to message compose
- [#2663](https://github.com/Yeraze/meshmonitor/issues/2663) — Add hardware model pie chart to Info tab
- [#2728](https://github.com/Yeraze/meshmonitor/issues/2728) — PirateWeather auto-responder script needs v2 API

## Upgrade Notes

- No database migrations required for v1 of Map Analysis. Configuration is stored per-browser in `localStorage` under the versioned key `mapAnalysis.config.v1`.
- Map Analysis uses your existing per-source read permissions — sources a user can't read silently contribute zero data.
- See the new [Map Analysis docs](https://meshmonitor.org/features/map-analysis) for layer-by-layer details, lookback semantics, and performance guardrails.

**Full Changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.0.2...v4.1.0


## [4.0.2] - 2026-04-28

# MeshMonitor v4.0.2

## Summary

This release is a follow-up to the v4.0.1 hotfix and continues hardening the new multi-source architecture introduced in 4.0. It fixes a Postgres upgrade failure where migration 028 left a legacy single-column UNIQUE constraint on `user_notification_preferences.userId` that blocked saving notification preferences on any non-default source. It scopes several remaining tabs and queries to the active source — Notifications, Settings, the Virtual Node info panel, and the latest-telemetry-value rollup — fixing cases where users on Source 2+ saw default-source data. It resolves an upgrade-time crash on MySQL where migration 037 attempted to recreate a foreign key with a duplicate name, plus a startup crash in the packet-log retention timer. The unified channel/messages experience now correctly saves channel names, routes cross-source actions to the right node, and stops the source picker from drifting. The Messages composer now supports multi-line input (Enter sends, Shift+Enter inserts a newline). On the database side, composite indexes back the hot per-source query patterns and the default Postgres/MySQL pool size has been raised to keep up with per-source polling fan-out.

## Bug Fixes

- fix(notifications): scope channels per-source + drop legacy unique constraint (#2843)
- fix(settings): scope per-source reads to per-source namespace only (#2842)
- fix(upgrade): MySQL migration 037 FK + packet-log timer crash (#2838)
- fix(unified): channel-name save, cross-source routing, picker drift (#2837)
- fix(info): show per-source admin commands status in Virtual Node panel (#2835)
- fix(telemetry): scope getLatestTelemetryValueForAllNodes by sourceId (#2834)
- fix(sources): remove FE virtualNode port == source port block (#2832)

## Features

- feat(messages): multi-line compose — Enter sends, Shift+Enter inserts a newline (#2841)

## Performance

- perf(db): composite indexes for hot query patterns + raise default PG/MySQL pool size (#2833)

## Release

- chore(release): bump version to 4.0.2 (#2844)

## Issues Resolved

- #2836 — v4.0.1 hotfix: migration 32/33 hang on MySQL upgrade
- #2768 — Incorrect value on last-traced time
- #2723 — v4.0.0-beta5: all connected nodes use the same script settings

## Upgrade Notes

- **PostgreSQL** users who saw `duplicate key value violates unique constraint "user_notification_preferences_userId_key"` when saving notification preferences on a secondary source: this is fixed by new migration **051**, which runs automatically at startup and drops the legacy single-column UNIQUE.
- **MySQL** users upgrading from 3.12 → 4.0 who hit the migration 037 foreign-key error or a server crash from the packet-log timer: this is fixed by #2838 and the upgrade should now complete cleanly.
- No manual action required for either fix — both are covered by the automatic migration runner on startup.

**Full Changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.0.1...v4.0.2

## [4.0.1] - 2026-04-27

# MeshMonitor v4.0.1

Hotfix release for v4.0.0. Addresses critical migration and stability issues encountered during 3.12 → 4.0 upgrades, plus several multi-source bugs reported by early upgraders. The server now survives SIGTERM and DB-not-ready conditions during long migrations, preserves legacy telemetry and neighbor data when migrating from 3.12, and correctly maps existing 3.x data structures into the new multi-source schema. Multi-source operation is more forgiving: virtual node ports may now equal a source TCP port, and the auto-favorite warning is correctly scoped to the active source. Also includes Node base image security upgrades and a settings hydration fix.

## Bug Fixes

- Migrations: preserve legacy telemetry & neighbor data on 3.12 → 4.0 upgrade (#2827)
- Migrations: support 4.0 multi-source data structures in migrate-db tool (#2829)
- Server: survive SIGTERM and DB-not-ready during long migrations (#2825)
- Auto-favorite: scope status fetch to active source (#2828, fixes #2826)
- Sources: allow virtualNode.port to equal source TCP port (#2823, fixes [#2823](https://github.com/Yeraze/meshmonitor/issues/2823))
- Settings: stop re-POSTing tracerouteIntervalMinutes on hydration (#2822)

## Security

- Node base image: 24.14.0 → 24.14.1 → 24.15.0 (Alpine 3.22) (#2820, #2821)

## Issues Resolved

- #2826 — Autofavorite displays warning even when node is client_base
- #2823 — Virtual Node port cannot equal the source TCP port

## Upgrade Notes

If you are upgrading from 3.12 directly to 4.0, this release is strongly recommended — it preserves legacy telemetry and neighbor data that earlier 4.0.0 builds could lose during the migration. Long migrations are now resilient to SIGTERM and database-not-ready races, so container restarts during the upgrade no longer corrupt state.

**Full Changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.0.0...v4.0.1


## [4.0.0] - 2026-04-27

# MeshMonitor v4.0.0 — Multi-Source

This is the **general availability** release of MeshMonitor 4.0. The 4.0 line introduces **Multi-Source** support — a single MeshMonitor instance can now connect to **multiple Meshtastic nodes simultaneously**, each with its own Virtual Node, auto-responder, scheduler, and per-source permission matrix. 4.0 ships extensive schema migrations, a reorganized permission model, and removes several environment variables (including the Virtual Node env vars) in favor of per-source UI configuration. Since `v4.0.0-beta14`, this release rolls up two stabilization bug fixes, dev compose cleanup, dependency bumps, and the version bump to GA.

## Action Required After Upgrade

- **Permissions** — The permission matrix is now per-source. Open **Settings → Users** and verify each user's access on every source transferred over correctly. See [Per-Source Permissions](https://meshmonitor.org/features/per-source-permissions).
- **Automation** — Auto-responder, AutoTraceroute, Auto Favorite, Auto-Ping, Auto-Acknowledge, geofences, and other automation settings are now per-source. Open the **Automation** tab on each source and confirm everything migrated as expected.
- **Configuration** — Several environment variables (including Virtual Node env vars) are removed; per-source settings now live in the UI. See [Multi-Source](https://meshmonitor.org/features/multi-source).
- **Back up your `/data` volume before upgrading.**

## Bug Fixes

- Stabilize Unified source node count when selected source changes (#2806, closes #2805)
- Clear `packet_log` when purging all nodes (#2807, closes #2637)

## CI / Dev

- Drop stale `RATE_LIMIT_*` compose overrides (#2808)
- Cut 4.0.0 release commit (#2819)

## Dependencies

### Production
- Production dependencies group — 7 updates (#2810)
- `express-rate-limit` 8.3.2 → 8.4.1 (#2813)
- `maplibre-gl` 5.23.0 → 5.24.0 (#2814)
- `lucide-react` 1.8.0 → 1.11.0 (#2816)

### Development
- `vitest` 4.1.4 → 4.1.5 (#2809)
- `jsdom` 29.0.2 → 29.1.0 (#2811)
- `puppeteer` 24.41.0 → 24.42.0 (#2812)
- `@tanstack/react-query-devtools` 5.99.2 → 5.100.5 (#2815)
- `@typescript-eslint/parser` 8.58.2 → 8.59.0 (#2818)

## Issues Resolved

- #2805 — [BUG] Unified source node count changes incorrectly based on selected source
- #2787 — [FEAT] separate node database for different frequency/modulation
- #2637 — [BUG] nodes not fully deleted

## Need Help?

- Visit [meshmonitor.org](https://meshmonitor.org) for the full 4.0 documentation and migration guide
- Submit bugs at [github.com/Yeraze/meshmonitor/issues](https://github.com/Yeraze/meshmonitor/issues)
- Join our [Discord](https://discord.gg/JVR3VBETQE) to discuss any issues you find

**Full Changelog:** https://github.com/Yeraze/meshmonitor/compare/v4.0.0-beta14...v4.0.0

## [3.12.0] - 2026-04-03

## What's New in v3.12.0

### Features

- **Reverse proxy authentication** — Support for Cloudflare Access, oauth2-proxy, and other reverse proxy auth providers (#2539)
- **Telemetry widget display modes** — Gauge and numeric display modes for telemetry widgets with per-widget persistence (MM-67, MM-80, #2537, #2550, #2554)
- **Per-channel/DM notification muting** — Mute notifications per channel or DM with time-based options (MM-77, #2549)
- **Auto heap management** — Prevents node OOM crashes with automatic memory management (#2555, MM-100, #2563)
- **Delete channel** — Delete channel button with message and DB record cleanup (#2531, #2533)
- **V1 API status endpoint** — `/api/v1/status` endpoint and WebSocket Bearer token auth (#2527)
- **Custom tileserver style** — Generate default `style.json` from custom tileserver (#2551)
- **System tests CI** — Self-hosted runner workflow for hardware-integrated system tests (#2569)
- **Homepage refresh** — Updated MeshMonitor.org homepage content and structure (#2542)

### Bug Fixes

- **WebSocket connection with BASE_URL** — Fixed Socket.io silently failing when `<base>` tag is present; explicit URL + polling-first transport (#2567)
- **CSP WebSocket support** — Added `ws:`/`wss:` to Content-Security-Policy `connect-src` (#2567)
- **Widget mode/range BASE_URL** — `useWidgetMode`/`useWidgetRange` now respect BASE_URL for API calls (#2567)
- **Notification muting** — Unread count badges and notification sounds now properly respect mute settings (#2570)
- **Device config cache** — Config changes (LoRa, network, position, MQTT, etc.) immediately update the in-memory cache (#2568)
- **Telemetry gauge/numeric display bugs** — Fixed mode display issues (MM-99, #2564)
- **Private channel data masking** — Extended masking to telemetry and traceroute fields; prevent location data leaking through nodes API (MM-47, #2544, #2546)
- **Mark-as-read PostgreSQL** — Fixed mark-as-read failing on PostgreSQL (#2535)
- **Map preferences migration** — Migrated from raw SQL to Drizzle ORM (#2524, #2526)
- **Packet monitor resize** — Invalidate map size when packet monitor is resized (#2553)
- **PSK preservation** — Preserve `AQ==` PSK shorthand verbatim in channel database on save (#2559)
- **MeshCore auto-connect** — Auto-connect MeshCore on startup (MM-31, #2543)
- **Packet monitor encryption check** — Use `decryptedBy` flag for `isEncrypted` check (#2541)
- **Zoom-based label visibility** — Apply to MeshCore map markers (#2525, #2529)
- **Database migration test** — Fixed pipefail, empty count guards, auto build:server (#2568)
- **System test reliability** — Favorites ±1 variance, missing `.env` for CI (#2572)

### Other

- **Translations update** from Hosted Weblate (#2516)
- **Test coverage** — Phase 1 and Phase 2 coverage tests toward 50% target (MM-49, #2547, #2552)
- **PirateWeatherADV** — Added community script to User Scripts Gallery (#2561)
- **Tulsa/Broken Arrow Mesh** — Added to site gallery (#2523)
- **Documentation** — Telemetry widgets, homepage refresh, notification muting docs (MM-77, MM-78, MM-79, #2556)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.11.1...v3.12.0

## [3.11.1] - 2026-03-30

## What's Changed

### New Features
- **Custom MapLibre style JSON upload & switcher** — Upload or fetch MapLibre GL style JSON files and switch between them via a dropdown on the map when using vector tilesets. Styles are persisted as server default with per-browser override. (#2492)
- **Native desktop notifications for Tauri app** — Replaces web push (which requires SSL) with native OS notifications via node-notifier. Same user preference filtering, triggered server-side. (#2518)

### Bug Fixes
- **Tile server CORS fix** — Test Connection now routes through the backend proxy, eliminating the add-bogus-URL-reload-edit workaround when adding custom tileservers (#2493)
- **Node list timestamp accuracy** — `lastHeard` now uses server time instead of device `rxTime`, fixing incorrect "last seen" times when the local node's clock drifts (#2494)
- **Neighbor timestamp normalization** — Handles mixed seconds/milliseconds in old `neighbor_info` data so "Last Seen" in neighbor popups no longer shows 1970 dates (#2514, closes #2458)
- **SNR 0 dB MQTT misclassification** — Pure RF links with SNR exactly 0 dB are no longer incorrectly classified as MQTT/IP (#2515, closes #2512)
- **TypeScript 6 compatibility** — Added CSS type declarations required by TS 6's stricter import checking (#2517)
- **Desktop build path length** — Fixed NSIS installer failure on Windows by using production-only node_modules (#2519)

### Maintenance
- **Protobufs v2.7.20** — New hardware models (TBEAM_BPF, MINI_EPAPER_S3, TDISPLAY_S3_PRO), LORAWAN_BRIDGE port, SCD30 sensor, TAKConfig module (#2495)
- **MySQL service in release pipeline** — Fixes release test failures (#2491)
- **Dependency updates** — TypeScript 6, i18next 26, react-i18next 17, lucide-react 1.x, xmldom 0.9, rollup patch, CI action bumps
- **Translations** — Updated from Hosted Weblate (#2482)
- **Docs** — Emacs client added to README (#2513)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.11.0...v3.11.1

## [3.11.0] - 2026-03-29

## What's Changed

### New Features
- **GeoJSON/KML/KMZ overlay layer support** — Upload geospatial files as map overlays with per-layer styling, visibility toggles, and simplestyle-spec support. KML/KMZ files are automatically converted to GeoJSON on upload. Files placed in `/data/geojson/` are auto-discovered. (#2488, closes #2487)

### Bug Fixes
- **Duplicate cron jobs after reconnects** — Timer triggers (auto-welcome, scheduled scripts) fired multiple times after device reconnects due to callback accumulation in the configComplete handler (#2489)
- **Audit log FK constraint on channel migration** — Channel migration at startup used userId 0 which doesn't exist, causing SQLITE_CONSTRAINT_FOREIGNKEY error (#2486, reported in #2425)

### New Dependencies
- `@tmcw/togeojson` — KML to GeoJSON conversion
- `@xmldom/xmldom` — XML parsing for KML
- `jszip` — KMZ (ZIP archive) extraction

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.10.4...v3.11.0


## [3.10.4] - 2026-03-28

## What's Changed

### Bug Fixes
- **Fix reconnect flood on WiFi-connected devices** — Schedulers now wait for `configComplete` before starting, with staggered initialization and TCP backpressure handling to prevent overwhelming WiFi-connected Meshtastic devices (#2479, closes #2474)
- **Detect and recover from phantom TCP connections** — Adds buffer staleness detection and forced reconnect when data arrives but no messages are parsed, fixing a long-standing issue with USB serial bridges losing inbound data after hours (#2480)
- **Polygon geofence trigger button never enables** — Fixed Leaflet's double-click zoom consuming the polygon finalization event; polygon shape now updates progressively as vertices are added (#2481)
- **Permissions swap fails on SQLite CHECK constraint** (#2476)

### Improvements
- **Expanded repository test coverage** — 363 new tests across all database backends (SQLite, PostgreSQL, MySQL) covering nodes, channels, notifications, neighbors, traceroutes, ignored nodes, channel database, and settings repositories (#2477)
- **Flaky system test fix** — Added retry logic to config import CSRF/login step (#2479)
- **Translation updates** from Hosted Weblate (#2459)

### Issues Closed
- #2474 — [BUG] Disconnects on 3.10.2
- #2475 — [SUPPORT] Telegram proxy
- #2425 — [FEAT] Channel Migration on container start

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.10.3...v3.10.4


## [3.10.3] - 2026-03-27

## What's New

### Features
- **Daily Security Digest via Apprise** — Schedule daily security reports (summary or detailed) delivered via Apprise to Discord, Slack, email, or 80+ other services. Configurable from the Security tab with enable toggle, Apprise URL, time picker, report type, format (plain text or markdown), and "Send Now" button. (#2471, closes #2468)
- **Chronological SNR Chart** — Route segment popups now have a "Time of Day" / "Over Time" toggle, showing SNR trends over actual dates to track signal quality improvement or degradation. (#2467, closes #2464)
- **Reversed Neighbor Arrows** — Neighbor connection arrows now point from the heard neighbor toward the receiving node, correctly representing communication direction. Arrows placed at 25%, 50%, and 75% along the line for visibility at any zoom level. (#2463, closes #2456)

### Bug Fixes
- **Comprehensive packet_log timestamp migration** — Fixed multiple functions still using seconds-based calculations for packet_log queries after the millisecond migration. Affected Top Broadcasters counts (inflated ~1000x), packet cleanup, and direct neighbor RSSI stats. Also fixed table header alignment in Top Broadcasters. (#2470, closes #2469)
- **Neighbor info timestamp units** — Fixed "last seen" in Neighbor Connection popups showing wildly incorrect times due to seconds/milliseconds mismatch. (#2461, closes #2458)
- **Channel swap detection** — Fixed channel migration only detecting one direction of a swap, causing message history loss and permissions UNIQUE constraint errors when channels swap positions. (#2460, closes #2425)
- **Relay node filter by hop distance** — "Last Hops" filter dropdown now only shows plausible relay candidates (direct neighbors or 1-hop nodes), matching the column display logic. (#2462, closes #2457)
- **Meshtastic connection timing defaults** — Increased default timeouts (connect: 10s→60s, reconnect initial delay: 1s→60s, module config delay: 100ms→1s) based on community feedback to reduce Node ID change issues during config sync. (#2472, relates to #2316)

### Other
- **Site Gallery** — Added NWI Mesh Net (Northwest Indiana) (#2466, closes #2465)
- **Translations** — Updated translations from Hosted Weblate (#2416)

## [3.10.2] - 2026-03-26

## MeshMonitor v3.10.2

### Bug Fixes
- **#2438** fix: rename legacy system_backup_history columns ([#2419](https://github.com/Yeraze/meshmonitor/issues/2419))
- **#2442** fix: add missing api_tokens name column ([#2435](https://github.com/Yeraze/meshmonitor/issues/2435))
- **#2444** fix: correct frequency display when channelNum is 0 — implements DJB2 hash matching firmware ([#2436](https://github.com/Yeraze/meshmonitor/issues/2436))
- **#2449** fix: change traceroute "MQTT" label to "IP" for non-LoRa hops ([#2443](https://github.com/Yeraze/meshmonitor/issues/2443))
- **#2450** fix: replace node-cron with croner for missed execution recovery ([#2409](https://github.com/Yeraze/meshmonitor/issues/2409))
- **#2451** fix: auto-mark incoming messages as read when viewing channel/DM ([#2316](https://github.com/Yeraze/meshmonitor/issues/2316))
- **#2434** fix: packet monitor renders on mobile devices

### Features
- **#2433** feat: detect channel moves on startup, migrate messages and permissions
- **#2439** feat: migrate automation channel references on channel move ([#2425](https://github.com/Yeraze/meshmonitor/issues/2425))
- **#2448** feat: add `extraEnv` support to Helm chart for arbitrary environment variables

### Security
- **#2446** fix: upgrade ARMv7 base image to node:22.22.1-bookworm-slim (fixes critical zlib vulnerability)
- **#2447** security upgrade node to 22.22.2-bookworm-slim

### Testing
- 3110 unit tests pass
- 11/11 system tests pass (config import, security, reverse proxy, OIDC, backup/restore, DB migration, API exercise across SQLite/Postgres/MySQL)
- 3/3 backend soak tests pass (300s each, no errors)

## [3.10.1] - 2026-03-25

## Changes since v3.10.0

### Features
- Dead nodes report with bulk delete on Security tab (#2414)
- Icon style toggle — switch between Lucide and emoji sidebar icons (#2420)
- API exercise test validates response structure on all 3 backends (#2422)

### Bug Fixes
- Channel database no longer shadows device channels with same PSK (#2415)
- System backup history queries use wrong column names (#2421)
- Left-align all packet monitor table columns, fix missing Date colgroup (#2428)
- Add UNIQUE constraint to notification preferences userId — fixes 500 on save (#2429)
- Auto-mark messages as read when viewing channel or DM — fixes persistent unread indicator (#2430)

## [3.10.0] - 2026-03-24

## MeshMonitor v3.10.0

Major release featuring comprehensive database architecture refactoring — **5,672 lines of code removed** across 278 files — plus new features and dozens of bug fixes.

### New Features
- **Channel drag-and-drop reorder** with automatic message history migration (#2411)
- **Dead nodes report** with bulk delete on Security tab (#2414)
- **Rsyslog server setting** in network configuration (#2410)
- **Polar grid map overlay** for directional analysis (#2359)
- **Configurable default map center** (#2350)
- **Auto responder environment variables** for external scripts (#2356)
- **Millisecond packet timestamps** with dedicated date column (#2403)
- **OIDC retry on failure** — auth no longer permanently disables (#2402)

### Database Architecture (5,672 lines removed)
- Full async migration — all sync database calls replaced (Phase 1-4: #2323, #2324, #2325, #2330, #2332, #2335)
- Repository pattern — monolithic DatabaseService decomposed into domain-specific repositories (#2309, #2310)
- Centralized migration registry with clean v3.7 baseline (#2315)
- N+1 query elimination in security scanner, neighbor info, and node queries (#2336, #2339, #2404)
- Cross-database helpers: `col()`, `upsert()`, `insertIgnore()`, `getAffectedRows()` (#2372, #2374, #2376, #2389)

### Bug Fixes
- Channel database no longer shadows device channels with same PSK (#2415, #2413)
- PostgreSQL connection pool exhaustion with 200+ nodes (#2404)
- Local node no longer self-flags security warnings or bounces link quality (#2407)
- Key mismatch warnings now properly clear after resolution (#2406)
- Admin keys no longer show as [object Object] (#2408)
- Traceroute race conditions and duplication (#2366, #2380, #2387)
- MQTT detection and visual distinction in traceroutes (#2302)
- PKI_UNKNOWN_PUBKEY key mismatch flagging (#2382)
- PG packet monitor showing hex IDs instead of node names (#2406)
- Time offset flags not persisted on SQLite (#2379)
- Maintenance service scheduling drift and timezone bugs (#2338)
- Packet monitor ordering with same-second timestamps (#2369, #2403)

## [3.9.5] - 2026-03-16

## What's Changed in v3.9.5

### Bug Fixes
- **fix: SQLite migrations 083/084 skipped due to early return in 082** — Users upgrading from pre-3.9 on SQLite were missing the `lastMeshReceivedKey` column, crashing node queries and auto-delete-by-distance. ([#2301](https://github.com/Yeraze/meshmonitor/pull/2301), fixes [#2296](https://github.com/Yeraze/meshmonitor/issues/2296))
- **fix: allow 0 for traceroute expiration hours setting** — Backend rejected 0 for "Re-traceroute after" even though the frontend and server route allowed it. ([#2300](https://github.com/Yeraze/meshmonitor/pull/2300))
- **fix: polish Auto Delete by Distance UI** — Aligned header checkbox pattern, Run Now button, disabled states, and fixed "Invalid Date" on PostgreSQL. ([#2297](https://github.com/Yeraze/meshmonitor/pull/2297))
- **fix: use correct column names for inactive node queries on PostgreSQL/MySQL** — Fixed nullable `lastHeard` causing TypeScript null check failures. ([#2282](https://github.com/Yeraze/meshmonitor/pull/2282), fixes [#2281](https://github.com/Yeraze/meshmonitor/issues/2281))
- **fix: guard against local node echo processing and reboot-merge races** — Prevents local node echoed NodeInfo from overwriting data or triggering false key mismatch flags. ([#2278](https://github.com/Yeraze/meshmonitor/pull/2278), fixes [#2277](https://github.com/Yeraze/meshmonitor/issues/2277))
- **fix: stop broadcasting stale public key in NodeInfo exchanges** — Fixed MeshMonitor broadcasting cached stale keys, causing firmware 2.7.19 to reject the node. ([#2276](https://github.com/Yeraze/meshmonitor/pull/2276), fixes [#2275](https://github.com/Yeraze/meshmonitor/issues/2275))
- **fix: adjust auto-traceroute interval and expiration limits** — ([#2272](https://github.com/Yeraze/meshmonitor/pull/2272))
- **fix: preserve traceroute request node order from virtual node** — ([#2279](https://github.com/Yeraze/meshmonitor/pull/2279))
- **fix: rename Exchange User Info to Exchange Node Info** — ([#2280](https://github.com/Yeraze/meshmonitor/pull/2280))

### Features
- **feat: auto delete nodes by distance** — Automatically remove nodes outside a configured radius. ([#2270](https://github.com/Yeraze/meshmonitor/pull/2270))
- **feat: direct radio links visualization with simplified map overlays** — ([#2268](https://github.com/Yeraze/meshmonitor/pull/2268))

### Dependency Updates
- better-sqlite3 12.6.2 → 12.8.0 ([#2295](https://github.com/Yeraze/meshmonitor/pull/2295))
- mysql2 3.19.0 → 3.20.0 ([#2288](https://github.com/Yeraze/meshmonitor/pull/2288))
- jsdom 28.1.0 → 29.0.0 ([#2292](https://github.com/Yeraze/meshmonitor/pull/2292))
- docker/build-push-action 6 → 7 ([#2285](https://github.com/Yeraze/meshmonitor/pull/2285))
- dorny/paths-filter 3 → 4 ([#2284](https://github.com/Yeraze/meshmonitor/pull/2284))
- @typescript-eslint/eslint-plugin 8.56.1 → 8.57.0 ([#2294](https://github.com/Yeraze/meshmonitor/pull/2294))
- @typescript-eslint/parser 8.56.1 → 8.57.0 ([#2289](https://github.com/Yeraze/meshmonitor/pull/2289))
- @vitest/coverage-v8 4.0.18 → 4.1.0 ([#2290](https://github.com/Yeraze/meshmonitor/pull/2290))
- puppeteer 24.38.0 → 24.39.1 ([#2291](https://github.com/Yeraze/meshmonitor/pull/2291))
- Production dependencies group update ([#2287](https://github.com/Yeraze/meshmonitor/pull/2287))
- Development dependencies group update ([#2286](https://github.com/Yeraze/meshmonitor/pull/2286))

### Other
- chore: add /create-pr slash command for PR workflow ([#2298](https://github.com/Yeraze/meshmonitor/pull/2298))
- Translations update from Hosted Weblate ([#2271](https://github.com/Yeraze/meshmonitor/pull/2271))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.9.4...v3.9.5

## [3.9.4] - 2026-03-15

## What's New

### Auto Delete by Distance
A new automation feature that automatically removes nodes beyond a configurable distance threshold from your home coordinate. Keep your node database focused on your local mesh.

- **Home coordinate** — Set your location manually or use your connected node's position
- **Distance threshold** — Configure the maximum distance (in km or miles) to keep nodes
- **Configurable interval** — Run cleanup every 6, 12, 24, or 48 hours
- **Protected nodes** — Favorited nodes and your local node are never deleted
- **Activity log** — Track what was deleted and when
- **Run Now** — Trigger an immediate cleanup from the Automation tab

### Auto Traceroute Improvements
- **Retraceroute After** now accepts **0 hours**, meaning nodes are always eligible for retraceroute on every cycle ([#2269](https://github.com/Yeraze/meshmonitor/issues/2269))
- **Minimum interval** raised to **3 minutes** to prevent excessive mesh traffic

## Bug Fixes
- **Multi-database parity** — Implemented missing PostgreSQL/MySQL methods for full feature parity across all backends ([#2267](https://github.com/Yeraze/meshmonitor/pull/2267))
- **Auto-key repair** — Fixed state tracking on PostgreSQL/MySQL and improved device DB awareness ([#2264](https://github.com/Yeraze/meshmonitor/pull/2264))
- **System tests** — Dev containers are now shut down before system tests to prevent port conflicts

## Translations
- Updated Spanish translations ([#2271](https://github.com/Yeraze/meshmonitor/pull/2271))

## PRs Included
- [#2270](https://github.com/Yeraze/meshmonitor/pull/2270) — feat: auto delete nodes by distance ([#2266](https://github.com/Yeraze/meshmonitor/issues/2266))
- [#2272](https://github.com/Yeraze/meshmonitor/pull/2272) — fix: auto-traceroute interval and expiration limits ([#2269](https://github.com/Yeraze/meshmonitor/issues/2269))
- [#2267](https://github.com/Yeraze/meshmonitor/pull/2267) — fix: multi-database parity
- [#2264](https://github.com/Yeraze/meshmonitor/pull/2264) — fix: auto-key repair on PostgreSQL/MySQL
- [#2271](https://github.com/Yeraze/meshmonitor/pull/2271) — Translations update from Hosted Weblate
- [#2274](https://github.com/Yeraze/meshmonitor/pull/2274) — chore: bump version to 3.9.4

## Issues Resolved
- [#2266](https://github.com/Yeraze/meshmonitor/issues/2266) — Delete Nodes from Database by Distance Threshold
- [#2269](https://github.com/Yeraze/meshmonitor/issues/2269) — Auto Traceroute time interval

## [3.9.3] - 2026-03-14

## What's Changed

### Bug Fixes

- **fix: packet monitor infinite scroll and duplicate rows** (#2259)
  - Added viewport height constraint so the virtualizer properly constrains rendering
  - Replaced broken IntersectionObserver with virtualizer-based scroll detection
  - Deduplicated packets by ID to prevent overlap from polling refetch offset shifts
  - Closes #2254

- **fix: security page crashes when Drizzle schema has columns missing from DB** (#2257)
  - Added try/catch fallback to raw SQL when Drizzle query fails due to missing columns
  - Prevents crash when migration 084 hasn't run yet

- **fix: OSM tiles blocked by missing Referer header** (#2261)
  - Changed Helmet's Referrer-Policy from `no-referrer` to `strict-origin-when-cross-origin`
  - OSM tile servers require a Referer header per their usage policy
  - Closes #2260

- **fix: auto-responder Cyrillic params mangled by homoglyph normalization** (#2262)
  - Homoglyph normalization was replacing some Cyrillic chars with Latin equivalents in extracted parameters, breaking geocoding APIs
  - Now extracts parameters from original message text, preserving full Unicode
  - Closes #2258

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.9.2...v3.9.3

## [3.9.2] - 2026-03-14

## v3.9.2 - Hotfix

### Bug Fixes
- **fix: wrong property names for Postgres/MySQL pools in getKeyRepairLogAsync** (#2251) — The key mismatch history query used incorrect property names (`pgPool` instead of `postgresPool`) causing `Cannot read properties of undefined (reading 'connect')` errors on PostgreSQL and MySQL backends when viewing the Security page.

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.9.1...v3.9.2

## [3.9.1] - 2026-03-14

## v3.9.1 - Hotfix

### Bug Fixes
- **fix: migration 084 fails when `auto_key_repair_log` table doesn't exist** (#2249, closes #2247) — Users upgrading to 3.9.0 who never enabled auto-key management would hit SQLite errors on the Security page. Migration now checks table existence before altering on all three backends (SQLite, PostgreSQL, MySQL), and query methods gracefully handle missing table/columns.

### Features
- **feat: configurable zoom level for neighbor info lines** (#2246, closes #2245) — Added a setting in the Map section to control the zoom level at which Neighbor Info lines are hidden. Defaults to 12 (previous hardcoded value).

### Documentation
- **docs: update architecture lessons and CLAUDE.md** (#2248) — Added Key Management & PKI section, settings allowlist guidance, and version bump file list.

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.9.0...v3.9.1

## [3.9.0] - 2026-03-13

## What's New in 3.9.0

### Key Mismatch Detection & Immediate Purge ([#2243](https://github.com/Yeraze/meshmonitor/pull/2243), closes [#2227](https://github.com/Yeraze/meshmonitor/issues/2227))

Proactively detects when a mesh node broadcasts a different public key than what's stored locally. When a mismatch is found, MeshMonitor can automatically purge the stale entry from your connected device to trigger re-discovery with the correct key.

- **Mismatch detection**: Compares mesh-received NodeInfo keys against stored keys in real-time
- **Immediate Purge toggle**: Optionally purge mismatched nodes on detection instead of going through the exchange retry cycle
- **Activity log enhancements**: Old/new key fragments and retry counts displayed in the Automation page activity log
- **Security Tab**: New Key Mismatch Events section showing mismatch history with status indicators
- **Channel-based exchanges**: NodeInfo exchanges for key repair are sent on the node's channel (not DM), since PKI-encrypted DMs fail when keys are mismatched
- Supports all three database backends (SQLite, PostgreSQL, MySQL)

### Map Visualization UI Overhaul ([#2237](https://github.com/Yeraze/meshmonitor/pull/2237))

Major refresh of the map interface with improved usability and visual consistency. Thanks to **@NearlCrews** for his work on this!

- **Consolidated map legend**: Merged position history legend into a single collapsible panel showing hop colors, link types, SNR quality, and position history gradient
- **Node hover isolation**: Hovering a node marker dims unrelated route/neighbor lines to trace paths per node
- **Zoom-adaptive filtering**: Poor/unknown SNR route segments and neighbor lines auto-hide at low zoom levels
- **Standardized overlay panel styling**: All panels now share consistent Catppuccin-themed styling
- **Tileset selector redesign**: Responsive 3-column grid layout replacing the old horizontal row
- **Improved touch detection**: Uses CSS media queries for accurate laptop+touchscreen handling

### Bug Fixes

- **Node uptime not showing on PostgreSQL/MySQL backends** ([#2242](https://github.com/Yeraze/meshmonitor/pull/2242))
- **Draggable overlay gets stuck off-screen on window resize** ([#2241](https://github.com/Yeraze/meshmonitor/pull/2241))
- **Map preferences not saving on PostgreSQL/MySQL backends** ([#2239](https://github.com/Yeraze/meshmonitor/pull/2239))

---

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.8.8...v3.9.0

## [3.8.8] - 2026-03-12

## What's Changed

### Features
- **Remote Admin: expanded device configuration** — Added 8 missing fields (rebroadcast mode, timezone, double-tap as button press, disable triple click, LED heartbeat, buzzer mode, button/buzzer GPIO) with full load/save support for remote nodes ([#2235](https://github.com/Yeraze/meshmonitor/pull/2235))
- **Packet Monitor: date display** — Time column now shows short date prefix for entries from prior days ([#2232](https://github.com/Yeraze/meshmonitor/pull/2232))
- **Startup environment logging** — All environment variables logged at startup with source tracking ([#2221](https://github.com/Yeraze/meshmonitor/pull/2221))

### Bug Fixes
- **Device metadata display** — Human-readable names for hardware model, role, and position flags on Remote Admin page ([#2236](https://github.com/Yeraze/meshmonitor/pull/2236))
- **Auto key management: non-message requests** — Key mismatch errors now detected for NodeInfo, telemetry, and position requests, not just DMs ([#2233](https://github.com/Yeraze/meshmonitor/pull/2233))
- **MQTT transport detection** — Now checks newer firmware `transportMechanism` enum in addition to legacy `viaMqtt` bool ([#2231](https://github.com/Yeraze/meshmonitor/pull/2231))
- **Database purge on PostgreSQL/MySQL** — Fixed purge of telemetry, messages, and traceroutes failing on non-SQLite backends ([#2230](https://github.com/Yeraze/meshmonitor/pull/2230), closes [#2228](https://github.com/Yeraze/meshmonitor/issues/2228))
- **Public key sync** — Prevent device sync from overwriting mesh-received public keys ([#2229](https://github.com/Yeraze/meshmonitor/pull/2229), closes [#2210](https://github.com/Yeraze/meshmonitor/issues/2210))
- **macOS x64 build** — Fixed build producing ARM64 binary instead of x86_64 ([#2226](https://github.com/Yeraze/meshmonitor/pull/2226), closes [#2224](https://github.com/Yeraze/meshmonitor/issues/2224))
- **Channel Database default key** — Support default key `AQ==` and fix permission check ([#2223](https://github.com/Yeraze/meshmonitor/pull/2223), closes [#2218](https://github.com/Yeraze/meshmonitor/issues/2218))
- **Noisy logs** — Reduced INFO-level log spam from poll endpoint and getDeviceConfig ([#2222](https://github.com/Yeraze/meshmonitor/pull/2222), closes [#2219](https://github.com/Yeraze/meshmonitor/issues/2219))

### Closed Issues
- [#2225](https://github.com/Yeraze/meshmonitor/issues/2225) — NEIGHBORINFO_APP not received (user config: CORE_PORTNUMS_ONLY rebroadcast mode)
- [#2220](https://github.com/Yeraze/meshmonitor/issues/2220) — Startup log for effective timing values

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.8.7...v3.8.8

## [3.8.7] - 2026-03-11

## Changes since v3.8.6

### Features
- **Configurable TCP timing and module config delay** ([#2216](https://github.com/Yeraze/meshmonitor/pull/2216)) — Closes [#2213](https://github.com/Yeraze/meshmonitor/issues/2213), [#2214](https://github.com/Yeraze/meshmonitor/issues/2214)
  - `MESHTASTIC_CONNECT_TIMEOUT_MS` — initial TCP connect timeout (default: 10s)
  - `MESHTASTIC_RECONNECT_INITIAL_DELAY_MS` — reconnect backoff base delay (default: 1s)
  - `MESHTASTIC_RECONNECT_MAX_DELAY_MS` — reconnect backoff cap (default: 60s)
  - `MESHTASTIC_MODULE_CONFIG_DELAY_MS` — delay between module config requests (default: 100ms)
- **Node ignore list for auto-acknowledge** ([#2212](https://github.com/Yeraze/meshmonitor/pull/2212)) — Suppress auto-ack for specific noisy/abusive nodes (thanks @ascendr)
- **Enhanced Node Status Widget** ([#2205](https://github.com/Yeraze/meshmonitor/pull/2205)) — Clickable node names, voltage column, uptime column (thanks @ascendr)

### Bug Fixes
- **Fix channel assignment for node communication** ([#2208](https://github.com/Yeraze/meshmonitor/pull/2208)) — Update node channel from all firmware-decoded packets instead of only NodeInfo, preventing nodes from getting stuck on wrong channel
- **Fix MQTT-sourced neighbor info creating bogus map connections** ([#2206](https://github.com/Yeraze/meshmonitor/pull/2206))
- **Fix iOS channel display ordering** ([#2204](https://github.com/Yeraze/meshmonitor/pull/2204)) — Match firmware config state machine order (thanks @NearlCrews)
- **Fix NodeStatusWidget excessive voltage re-fetching** ([#2207](https://github.com/Yeraze/meshmonitor/pull/2207)) — Replace raw fetch with React Query hook for caching/dedup

### Improvements
- **CSS design token consolidation** ([#2215](https://github.com/Yeraze/meshmonitor/pull/2215)) — Unified design tokens, fixed 42+ orphan variable references, fully themed LoginPage and TilesetSelector (thanks @ascendr)
- **Clarify Node Hops Calculation docs** ([#2211](https://github.com/Yeraze/meshmonitor/pull/2211)) — Document that "All messages" uses all packet types
- **Enhanced bug report template** ([#2209](https://github.com/Yeraze/meshmonitor/pull/2209))
- **Translation updates** ([#2196](https://github.com/Yeraze/meshmonitor/pull/2196))

## [3.8.6] - 2026-03-10

## What's New

### Features
- **Configurable Analytics Provider Settings** — Add optional web analytics to your MeshMonitor instance. Supports Google Analytics (GA4), Cloudflare Web Analytics, PostHog, Plausible, Umami, Matomo, and custom scripts. Configured via the Settings tab with automatic CSP integration. [#2200](https://github.com/Yeraze/meshmonitor/pull/2200) — closes [#2198](https://github.com/Yeraze/meshmonitor/issues/2198)
- **Last Hop Filter for Packet Monitor** — Filter packets by the last relay node that forwarded them. [#2199](https://github.com/Yeraze/meshmonitor/pull/2199)
- **Analytics Documentation** — New docs page covering all supported analytics providers, configuration, CSP handling, and privacy considerations. [#2203](https://github.com/Yeraze/meshmonitor/pull/2203)

### Bug Fixes
- **Upgrade Watchdog** — Accept both `.yml` and `.yaml` extensions for Docker Compose files, fixing auto-upgrade failures for some users. [#2201](https://github.com/Yeraze/meshmonitor/pull/2201) — closes [#2197](https://github.com/Yeraze/meshmonitor/issues/2197)
- **Packet Monitor UI** — Improve button contrast and detail popup readability. [#2195](https://github.com/Yeraze/meshmonitor/pull/2195)
- **Virtual Node** — Match physical radio's channel protobuf encoding exactly. [#2193](https://github.com/Yeraze/meshmonitor/pull/2193)
- **Virtual Node Config** — Only suppress duplicate `wantConfigId` requests, not new ones. [#2192](https://github.com/Yeraze/meshmonitor/pull/2192) — closes [#2191](https://github.com/Yeraze/meshmonitor/issues/2191)
- **Dashboard Widgets** — Filter empty distance buckets from dashboard widgets. [#2190](https://github.com/Yeraze/meshmonitor/pull/2190)
- **Message Queue** — Fix message queue service bugs and unskip all tests. [#2189](https://github.com/Yeraze/meshmonitor/pull/2189)

### Performance
- **Batch SQL Operations** — Convert N+1 delete loops to batch DELETE operations and optimize COUNT queries. [#2187](https://github.com/Yeraze/meshmonitor/pull/2187), [#2188](https://github.com/Yeraze/meshmonitor/pull/2188)
- **SQL COUNT Optimization** — Use SQL `COUNT(*)` instead of loading entire tables for count queries. [#2185](https://github.com/Yeraze/meshmonitor/pull/2185)

### Other
- Translations update from Hosted Weblate. [#2168](https://github.com/Yeraze/meshmonitor/pull/2168)
- Remove unused legacy functions from meshtasticManager.ts. [#2186](https://github.com/Yeraze/meshmonitor/pull/2186)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.8.5...v3.8.6

## [3.8.5] - 2026-03-09

## What's New

### Features
- **Packet Monitor as Sidebar Tab** — The Packet Monitor is now available as a dedicated sidebar tab in addition to the map panel ([#2180](https://github.com/Yeraze/meshmonitor/pull/2180), closes [#2179](https://github.com/Yeraze/meshmonitor/issues/2179))
- **Dedicated Packet Monitor Permission** — New `packetmonitor:read` permission controls access to the Packet Monitor. Packets are filtered server-side based on channel and DM permissions ([#2181](https://github.com/Yeraze/meshmonitor/pull/2181))
- **Dashboard Widgets** — Added hop distribution, distance distribution, and heatmap dashboard widgets ([#2164](https://github.com/Yeraze/meshmonitor/pull/2164), closes [#2162](https://github.com/Yeraze/meshmonitor/issues/2162))

### Bug Fixes
- **Virtual Node config loop** — Fixed config request loop caused by cached rebooted messages ([#2182](https://github.com/Yeraze/meshmonitor/pull/2182))
- **MeshCore contacts** — Fixed contacts not auto-updating on map and monitor page ([#2165](https://github.com/Yeraze/meshmonitor/pull/2165))
- **Backup modal UI** — Wider modal, styled buttons, improved spacing ([#2163](https://github.com/Yeraze/meshmonitor/pull/2163))
- **Mobile message input** — Full-width text input with buttons below ([#2161](https://github.com/Yeraze/meshmonitor/pull/2161))

### Performance
- **SQL COUNT optimization** — Use `COUNT(*)` instead of loading entire tables for count queries ([#2185](https://github.com/Yeraze/meshmonitor/pull/2185))
- **Batch DELETE operations** — Convert N+1 delete loops to batch DELETE statements ([#2187](https://github.com/Yeraze/meshmonitor/pull/2187))

### Maintenance
- Removed 1,182 lines of unused legacy functions from meshtasticManager.ts ([#2186](https://github.com/Yeraze/meshmonitor/pull/2186))
- Removed debug leftovers and fixed desktop version ([#2183](https://github.com/Yeraze/meshmonitor/pull/2183))
- Added tested hardware configurations documentation ([#2166](https://github.com/Yeraze/meshmonitor/pull/2166), [#2167](https://github.com/Yeraze/meshmonitor/pull/2167))
- Translation updates from Weblate ([#2128](https://github.com/Yeraze/meshmonitor/pull/2128))

### Dependency Updates
- mysql2 3.18.2 → 3.19.0 ([#2178](https://github.com/Yeraze/meshmonitor/pull/2178))
- express-rate-limit 8.2.1 → 8.3.0 ([#2177](https://github.com/Yeraze/meshmonitor/pull/2177))
- pg 8.19.0 → 8.20.0 ([#2176](https://github.com/Yeraze/meshmonitor/pull/2176))
- recharts 3.7.0 → 3.8.0 ([#2175](https://github.com/Yeraze/meshmonitor/pull/2175))
- puppeteer 24.37.5 → 24.38.0 ([#2174](https://github.com/Yeraze/meshmonitor/pull/2174))
- Production dependencies group update ([#2173](https://github.com/Yeraze/meshmonitor/pull/2173))
- Development dependencies group update ([#2172](https://github.com/Yeraze/meshmonitor/pull/2172))
- docker/login-action 3 → 4 ([#2171](https://github.com/Yeraze/meshmonitor/pull/2171))
- docker/setup-buildx-action 3 → 4 ([#2170](https://github.com/Yeraze/meshmonitor/pull/2170))
- docker/setup-qemu-action 3 → 4 ([#2169](https://github.com/Yeraze/meshmonitor/pull/2169))
- actions/upload-artifact 4 → 7 ([#2094](https://github.com/Yeraze/meshmonitor/pull/2094))
- actions/download-artifact 7 → 8 ([#2095](https://github.com/Yeraze/meshmonitor/pull/2095))

### Action Required for Admins
The new `packetmonitor:read` permission is granted to all users (including Anonymous) by default. If you need to restrict Packet Monitor access, review user permissions in **Settings → Users**.

---

## System Test Results

**Test Run:** 2026-03-09

| Test Suite | Result |
|------------|--------|
| Configuration Import | ✅ PASSED |
| Quick Start Test | ✅ PASSED |
| Security Test | ✅ PASSED |
| V1 API Test | ✅ PASSED |
| Reverse Proxy Test | ✅ PASSED |
| Reverse Proxy + OIDC | ✅ PASSED |
| Virtual Node CLI Test | ✅ PASSED |
| Backup & Restore Test | ✅ PASSED |
| Database Migration Test | ✅ PASSED |
| DB Backing Consistency | ✅ PASSED |

**Unit Tests:** 139 test files, 2,938 tests passed

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.8.4...v3.8.5

## [3.8.4] - 2026-03-08

# MeshMonitor v3.8.4

MeshCore hotfix release.

## What's Changed

### Bug Fixes
- fix: add defensive guards to MeshCore node rendering (#2158) — Closes #2157
- fix: MeshCore repeater serial protocol — three bugs (#2159)

### Details

**MeshCore Nodes crash (#2158):**
Enabling "Show MeshCore" on the Nodes page crashed when contacts had `null` SNR/RSSI values. Added type validation in `mapContactsToNodes()` and defensive guards in the render path.

**MeshCore Repeater protocol (#2159)** — contributed by @NearlCrews:
Three bugs prevented `MESHCORE_FIRMWARE_TYPE=repeater` from working:
- `firmwareType` env var was ignored when connecting via API
- Wrong line terminator (`\n` instead of `\r`) caused repeater to ignore all commands
- Missing wake-up sequence and wrong response parsing for repeater CLI format

### Issues Resolved
- #2157 — [BUG] Connecting Meshcore device results to "Nodes failed to Load" error

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.8.3...v3.8.4

## [3.8.3] - 2026-03-08

# MeshMonitor v3.8.3

## What's Changed

### Bug Fixes
- fix: resolve MeshCore display issues on Nodes page (#2151) — Closes #2154
- fix: enable receiving incoming messages on MeshCore companion devices (#2150) — Closes #2149

### Refactoring
- refactor: reorganize Settings page into focused sections (#2148)
- refactor: frontend review batch 1 — shared modal, toast theming, accessibility (#2152)
- refactor: frontend review batch 2 — design tokens, CSS split, lucide icons (#2153)
- refactor: frontend review batch 3 — error boundaries, context splitting (#2155)

### Features
- feat: add favorite lock toggle and filter (#2147)

### Documentation
- docs: add better-sqlite3 rebuild troubleshooting to LXC guide (#2146)

### Issues Resolved
- #2149 — [BUG] Meshcore Messaging only sends but cannot receive
- #2154 — [BUG] Telemetry Dashboard Search Broken

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.8.2...v3.8.3

## [3.8.2] - 2026-03-07

## What's Changed

### New Features
- **Chat auto-scroll to new messages** — When near the bottom of a chat, new incoming messages automatically scroll the view. Works for both channel messages and DMs. Also adds a "Jump to Bottom" button to the DM tab. ([#2143](https://github.com/Yeraze/meshmonitor/pull/2143), [#2142](https://github.com/Yeraze/meshmonitor/issues/2142))

### Bug Fixes
- **Fix lock icon on auto-favorites** — Auto-favorited nodes no longer show a lock icon; only manually-locked favorites display 🔒 ([#2144](https://github.com/Yeraze/meshmonitor/pull/2144))
- **Enable save for Dim Inactive Nodes settings** — Fix save button not enabling when changing dim inactive node settings ([#2140](https://github.com/Yeraze/meshmonitor/pull/2140), [#2138](https://github.com/Yeraze/meshmonitor/issues/2138))
- **Normalize homoglyphs in autoresponder matching** — Autoresponder now matches messages with homoglyph characters ([#2137](https://github.com/Yeraze/meshmonitor/pull/2137), [#2136](https://github.com/Yeraze/meshmonitor/issues/2136))

### Other
- docs: fix outdated paths and values in ARCHITECTURE_LESSONS.md ([#2139](https://github.com/Yeraze/meshmonitor/pull/2139))
- chore: bump version to 3.8.2 ([#2145](https://github.com/Yeraze/meshmonitor/pull/2145))


## [3.8.1] - 2026-03-05

## What's Changed

### New Features
- **Time Offset Security Detection** — Detect and flag mesh nodes whose clock is significantly out of sync (default threshold: 30 minutes, configurable via `TIME_OFFSET_THRESHOLD_MINUTES` env var). Displays in a new "Time Offset" section on the Security tab with human-readable offset and the node's reported time. ([#2130](https://github.com/Yeraze/meshmonitor/pull/2130))
- **LOG_LEVEL environment variable** — Configure server log verbosity via environment variable ([#2124](https://github.com/Yeraze/meshmonitor/pull/2124))

### Bug Fixes
- **Suppress ghost node resurrection after reboot** — Prevents nodes from reappearing after server restart ([#2129](https://github.com/Yeraze/meshmonitor/pull/2129), [#2123](https://github.com/Yeraze/meshmonitor/issues/2123))
- **Resolve test upgrade staying pending with Invalid Date** — Fix firmware upgrade test getting stuck ([#2127](https://github.com/Yeraze/meshmonitor/pull/2127), [#2125](https://github.com/Yeraze/meshmonitor/issues/2125))

### Other
- Translated using Weblate (Russian) ([#2069](https://github.com/Yeraze/meshmonitor/pull/2069))
- Bump version to 3.8.1 ([#2131](https://github.com/Yeraze/meshmonitor/pull/2131))

## [3.8.0] - 2026-03-04

## MeshMonitor v3.8.0

### Highlights

**Gateway OTA Firmware Updates (Experimental)** — Administrators can now check for, download, and flash Meshtastic firmware updates directly from the MeshMonitor UI via a step-by-step wizard in System Settings. Supports Stable, Alpha, and custom firmware URLs with automatic config backup, live progress streaming, and hardware-matched binary selection. Docker deployments only.

### New Features

- **Gateway OTA firmware updates** ([#2110](https://github.com/Yeraze/meshmonitor/pull/2110)) — Closes [#2108](https://github.com/Yeraze/meshmonitor/issues/2108)
- **Bell and position broadcast buttons** ([#2117](https://github.com/Yeraze/meshmonitor/pull/2117)) — Closes [#2113](https://github.com/Yeraze/meshmonitor/issues/2113), [#2114](https://github.com/Yeraze/meshmonitor/issues/2114)

### Bug Fixes

- **Disable OTA firmware updates on Tauri desktop builds** ([#2120](https://github.com/Yeraze/meshmonitor/pull/2120))
- **Prevent auto-favorites from overriding manual favorites** ([#2115](https://github.com/Yeraze/meshmonitor/pull/2115)) — Closes [#2111](https://github.com/Yeraze/meshmonitor/issues/2111)

### Documentation

- **Message delivery status icon documentation and confirmed CSS fix** ([#2121](https://github.com/Yeraze/meshmonitor/pull/2121)) — Closes [#2118](https://github.com/Yeraze/meshmonitor/issues/2118)
- **Add Utilization Alert to user scripts gallery** ([#2112](https://github.com/Yeraze/meshmonitor/pull/2112)) — Closes [#2109](https://github.com/Yeraze/meshmonitor/issues/2109)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.7.6...v3.8.0

## [3.7.6] - 2026-03-02

## What's Changed

### Bug Fixes
- **Accept new nodeNum on same-device reboot** — when firmware reboots with a different nodeNum, MeshMonitor now accepts it and merges the old node's metadata instead of rejecting it. The old approach caused identity mismatches where MeshMonitor used the old nodeNum while the firmware broadcast on the new one ([#2106](https://github.com/Yeraze/meshmonitor/pull/2106))
- **Fix isLocked desync for node names changed outside MeshMonitor** — node names changed via the Meshtastic app (or after factory reset) are now properly picked up. The `isLocked` flag was incorrectly blocking NodeInfo updates, the authoritative source for node identity ([#2106](https://github.com/Yeraze/meshmonitor/pull/2106))
- **Prevent duplicate outgoing messages in chat** ([#2104](https://github.com/Yeraze/meshmonitor/pull/2104)) — closes [#2027](https://github.com/Yeraze/meshmonitor/issues/2027)

### New Features
- **Per-node cooldown for geofence triggers** — prevent repeated geofence alerts for the same node within a configurable time window ([#2105](https://github.com/Yeraze/meshmonitor/pull/2105)) — closes [#2103](https://github.com/Yeraze/meshmonitor/issues/2103)

### Dependencies
- Bump mysql2 from 3.17.4 to 3.18.2 ([#2102](https://github.com/Yeraze/meshmonitor/pull/2102))
- Bump maplibre-gl from 5.18.0 to 5.19.0 ([#2101](https://github.com/Yeraze/meshmonitor/pull/2101))
- Bump @types/supertest from 6.0.3 to 7.2.0 ([#2100](https://github.com/Yeraze/meshmonitor/pull/2100))
- Bump pg and @types/pg ([#2099](https://github.com/Yeraze/meshmonitor/pull/2099))
- Bump globals from 17.3.0 to 17.4.0 ([#2098](https://github.com/Yeraze/meshmonitor/pull/2098))
- Bump production-dependencies group with 4 updates ([#2097](https://github.com/Yeraze/meshmonitor/pull/2097))
- Bump development-dependencies group with 3 updates ([#2096](https://github.com/Yeraze/meshmonitor/pull/2096))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.7.5...v3.7.6


## [3.7.5] - 2026-03-02

## What's Changed

### New Features
- **Resizable node list sidebar** — drag to resize the sidebar to your preference ([#2079](https://github.com/Yeraze/meshmonitor/pull/2079))
- **Multi-channel AutoAnnounce and AutoResponder** — configure automation on any channel, not just primary ([#2078](https://github.com/Yeraze/meshmonitor/pull/2078))
- **Search filtered by user permissions** — search results now respect channel/resource permissions ([#2090](https://github.com/Yeraze/meshmonitor/pull/2090))
- **Purge position history** — new action to clear position history for a node, plus taller actions dropdown ([#2086](https://github.com/Yeraze/meshmonitor/pull/2086)) — closes [#2082](https://github.com/Yeraze/meshmonitor/issues/2082)
- **Dedicated chat bubble theme variables** — improved text contrast and theming support for chat bubbles ([#2088](https://github.com/Yeraze/meshmonitor/pull/2088)) — closes [#2084](https://github.com/Yeraze/meshmonitor/issues/2084)

### Bug Fixes
- **Prevent ghost duplicate node on reboot** — fix for devices that reboot with a different nodeNum creating phantom entries ([#2091](https://github.com/Yeraze/meshmonitor/pull/2091))
- **Exclude MQTT-bridged nodes from auto-favourite** — nodes with 0 hops via MQTT are no longer auto-favourited ([#2087](https://github.com/Yeraze/meshmonitor/pull/2087)) — closes [#2085](https://github.com/Yeraze/meshmonitor/issues/2085)
- **Sort dropdown overflow with long translations** — fix sidebar overflow with long i18n strings ([#2083](https://github.com/Yeraze/meshmonitor/pull/2083)) — closes [#2081](https://github.com/Yeraze/meshmonitor/issues/2081)
- **Allow commas in embed allowed origins** — input field now correctly accepts comma-separated origins ([#2077](https://github.com/Yeraze/meshmonitor/pull/2077))

### Maintenance
- **Extract channel checkbox inline styles to CSS classes** ([#2089](https://github.com/Yeraze/meshmonitor/pull/2089))
- **Replace trivy-action with direct Trivy install** for security scan CI ([#2080](https://github.com/Yeraze/meshmonitor/pull/2080))
- **Stop system tests from rebuilding Docker image redundantly** — eliminates redundant builds and potential BuildKit cache corruption ([#2092](https://github.com/Yeraze/meshmonitor/pull/2092))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.7.4...v3.7.5

## [3.7.4] - 2026-02-28

## What's Changed

### Bug Fixes
- fix: allow any origin when embed allowedOrigins is blank (#2075) — Closes #2070
- fix: prevent stale position broadcasts from overwriting fixed position (#2071)
- fix: add embed.html to armv7 Dockerfile (#2067)
- fix: use --entrypoint in Docker smoke tests (#2068)

### Documentation
- docs: exclude design plans from published docs (#2074)
- docs: fix embed maps URL examples to match actual route (#2072)

### Issues Resolved
- #2070 [SUPPORT] Embed Maps
- #2065 v3.7.3 isn't tagged with latest

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.7.3...v3.7.4

## [3.7.3] - 2026-02-28

## MeshMonitor v3.7.3

### New Features

- **Embeddable Map Widgets** — Share a live view of your mesh network on any website via `<iframe>`. Create embed profiles with channel filters, map defaults, and allowed origins. Includes hop-colored markers, rich popups, neighbor info lines, traceroute paths, and CSP-secured origins. [#2055](https://github.com/Yeraze/meshmonitor/pull/2055)
- **Unified Message Search** — Search across all channels, DMs, and MeshCore messages with Ctrl+K / Cmd+K. Filter by sender, channel, date range, and scope. Click any result to jump to the message with highlight animation. REST API available at `GET /api/v1/messages/search`. [#2061](https://github.com/Yeraze/meshmonitor/pull/2061)

### Bug Fixes

- fix: persist Node Hops Calculation and Dim Inactive Nodes settings [#2049](https://github.com/Yeraze/meshmonitor/pull/2049) — closes [#2048](https://github.com/Yeraze/meshmonitor/issues/2048)
- fix: payload_size calculation to include encrypted payload [#2052](https://github.com/Yeraze/meshmonitor/pull/2052)
- fix: auto-welcome DMs send once and mark node immediately [#2057](https://github.com/Yeraze/meshmonitor/pull/2057) — closes [#2054](https://github.com/Yeraze/meshmonitor/issues/2054)
- fix: don't render false direct-line segment for unknown return path [#2058](https://github.com/Yeraze/meshmonitor/pull/2058) — closes [#2051](https://github.com/Yeraze/meshmonitor/issues/2051)
- fix: auto-assign IDs to geofence/timer triggers missing them [#2062](https://github.com/Yeraze/meshmonitor/pull/2062) — closes [#2059](https://github.com/Yeraze/meshmonitor/issues/2059)
- fix: add embed.html to armv7 Dockerfile [#2067](https://github.com/Yeraze/meshmonitor/pull/2067)
- fix: use --entrypoint in Docker smoke tests [#2068](https://github.com/Yeraze/meshmonitor/pull/2068)

### Improvements

- refactor: convert NodesTab sidebar from floating overlay to anchored sidebar [#2060](https://github.com/Yeraze/meshmonitor/pull/2060)
- Remove unused node-specific packet distribution endpoint [#2053](https://github.com/Yeraze/meshmonitor/pull/2053)

### Documentation & CI

- docs: update README for accuracy with current feature set [#2043](https://github.com/Yeraze/meshmonitor/pull/2043)
- docs: add screenshots to feature documentation pages [#2044](https://github.com/Yeraze/meshmonitor/pull/2044)
- docs: add animated hero carousel to landing page [#2045](https://github.com/Yeraze/meshmonitor/pull/2045)
- docs: add Embed Maps feature documentation [#2056](https://github.com/Yeraze/meshmonitor/pull/2056)
- ci: add post-build smoke test for Docker images [#2047](https://github.com/Yeraze/meshmonitor/pull/2047) — closes [#2046](https://github.com/Yeraze/meshmonitor/issues/2046)
- test: add settings persistence round-trip coverage [#2050](https://github.com/Yeraze/meshmonitor/pull/2050)

### Issues Resolved

- [#1976](https://github.com/Yeraze/meshmonitor/issues/1976) — Linux Raspbian baremetal; Node = v25.6.0
- [#2046](https://github.com/Yeraze/meshmonitor/issues/2046) — arm64 Docker image for 3.7.0 contains 0-byte files
- [#2048](https://github.com/Yeraze/meshmonitor/issues/2048) — UI Settings not persistent
- [#2051](https://github.com/Yeraze/meshmonitor/issues/2051) — Received traceroute request generates false return segment
- [#2054](https://github.com/Yeraze/meshmonitor/issues/2054) — Auto-welcome DMs send 3x and never mark node as welcomed
- [#2059](https://github.com/Yeraze/meshmonitor/issues/2059) — Geofence exit events never fire when entry+exit triggers lack IDs


## [3.7.2] - 2026-02-26

## What's Changed

### Security
- **Enforce channel-based permission checks on telemetry and position endpoints** — Anonymous and limited users can no longer fetch telemetry or position data for nodes on channels they don't have `viewOnMap` permission for. Closes AUTHZ-VULN-02 from the Shannon pentest. ([#2038](https://github.com/Yeraze/meshmonitor/pull/2038))
- **Regenerate session after authentication to prevent session fixation** ([#2034](https://github.com/Yeraze/meshmonitor/pull/2034))

### Features
- **Exchange Position with selectable channel** — Users can now choose which channel to send position exchange requests on. ([#2026](https://github.com/Yeraze/meshmonitor/pull/2026), closes [#2021](https://github.com/Yeraze/meshmonitor/issues/2021))
- **Light/dark overlay color schemes for map elements** — Map overlays now respect the current theme. ([#2028](https://github.com/Yeraze/meshmonitor/pull/2028), closes [#2020](https://github.com/Yeraze/meshmonitor/issues/2020))
- **Add Watch and Reboot + Home Assistant Bridge to user scripts gallery** — Two new community scripts from @maxhayim. ([#2039](https://github.com/Yeraze/meshmonitor/pull/2039), closes [#2035](https://github.com/Yeraze/meshmonitor/issues/2035), [#2036](https://github.com/Yeraze/meshmonitor/issues/2036))

### Bug Fixes
- **AutoAnnounce channel selection ignores disabled channels** ([#2025](https://github.com/Yeraze/meshmonitor/pull/2025), closes [#2024](https://github.com/Yeraze/meshmonitor/issues/2024))
- **Duplicate outgoing messages in chat** ([#2029](https://github.com/Yeraze/meshmonitor/pull/2029), closes [#2027](https://github.com/Yeraze/meshmonitor/issues/2027))
- **Deploy upgrade watchdog to legacy path for backward compat** ([#2030](https://github.com/Yeraze/meshmonitor/pull/2030), closes [#1888](https://github.com/Yeraze/meshmonitor/issues/1888))
- **Reduce node load to prevent firmware heap exhaustion** ([#2031](https://github.com/Yeraze/meshmonitor/pull/2031), closes [#2013](https://github.com/Yeraze/meshmonitor/issues/2013))
- **Poll interval now respects WebSocket connection state internally** ([#2032](https://github.com/Yeraze/meshmonitor/pull/2032))
- **Position precision accuracy was 2x off from Meshtastic documentation** — The accuracy estimate displayed for precision bits (both in the info panel and on the map rectangle) was double the correct value. Now matches Meshtastic docs exactly. ([#2040](https://github.com/Yeraze/meshmonitor/pull/2040), closes [#2037](https://github.com/Yeraze/meshmonitor/issues/2037))
- **Fix CSRF token invalidation in system tests** — After the session fixation fix, system tests needed to re-fetch the CSRF token post-login. ([#2042](https://github.com/Yeraze/meshmonitor/pull/2042))

### Translations
- Russian translation updates via Weblate ([#2033](https://github.com/Yeraze/meshmonitor/pull/2033), [#2041](https://github.com/Yeraze/meshmonitor/pull/2041))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.7.1...v3.7.2

## [3.7.1] - 2026-02-25

## MeshMonitor v3.7.1

Hotfix release for Auto Favorite settings persistence.

### Bug Fixes

- **Auto Favorite settings not persisting after save** — The Auto Favorite toggle would revert to disabled immediately after saving. The `autoFavoriteEnabled` and `autoFavoriteStaleHours` settings keys were missing from the `validKeys` allowlist in the POST `/api/settings` endpoint, causing them to be silently dropped. ([#2023](https://github.com/Yeraze/meshmonitor/pull/2023))

### Issues Resolved

- [#2022](https://github.com/Yeraze/meshmonitor/issues/2022) — Auto Favorite toggle does not persist (reverts to disabled after saving)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.7.0...v3.7.1

## [3.7.0] - 2026-02-25

## What's New

### Auto Favorite Automation ([#2018](https://github.com/Yeraze/meshmonitor/pull/2018))

Automatically favorite eligible nearby nodes for [zero-cost hop routing](https://meshtastic.org/blog/zero-cost-hops-favorite-routers/) on Meshtastic firmware 2.7+. When enabled on a **Router**, **Router Late**, or **Client Base** node, MeshMonitor detects 0-hop nodes and favorites them on your device — preserving hop counts across your mesh infrastructure without manual configuration.

- **Event-driven**: Nodes are favorited as soon as they are detected
- **Periodic cleanup**: Stale, out-of-range, or ineligible nodes are automatically unfavorited (configurable threshold, default 72h)
- **Manual favorites are never touched** — only auto-managed nodes are swept
- New **Auto Favorite** section in the Automation tab with enable toggle, staleness threshold, and status banners

### Other Features

- **Position precision accuracy estimates** — Channel UI now shows estimated accuracy for position precision settings ([#2008](https://github.com/Yeraze/meshmonitor/pull/2008))
- **Location indicators on all channels** — All location-enabled channels now show location sharing indicators ([#2007](https://github.com/Yeraze/meshmonitor/pull/2007))

## Bug Fixes

- **Packet routes** — Use async DB methods for PostgreSQL/MySQL compatibility ([#2016](https://github.com/Yeraze/meshmonitor/pull/2016))
- **Duplicate chat messages** — Prevented duplicate outgoing messages in chat ([#2012](https://github.com/Yeraze/meshmonitor/issues/2012), [#2015](https://github.com/Yeraze/meshmonitor/pull/2015))
- **Map position updates** — Fixed position updates for mobile/tracker nodes and a WebSocket position bug ([#2014](https://github.com/Yeraze/meshmonitor/pull/2014))
- **Homoglyph byte count** — Corrected optimized byte count display when homoglyph setting is enabled ([#2009](https://github.com/Yeraze/meshmonitor/pull/2009))

## Maintenance

- Clean up root markdown files ([#2011](https://github.com/Yeraze/meshmonitor/pull/2011))
- Bump production dependencies ([#1992](https://github.com/Yeraze/meshmonitor/pull/1992))
- Bump rollup dependencies ([#1993](https://github.com/Yeraze/meshmonitor/pull/1993), [#1996](https://github.com/Yeraze/meshmonitor/pull/1996))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.6.6...v3.7.0

## [3.6.6] - 2026-02-23

## What's Changed

### Features
- **Add homoglyph message optimization setting** — New setting to enable homoglyph character normalization for message display. Fixes [#1997](https://github.com/Yeraze/meshmonitor/issues/1997) ([#2000](https://github.com/Yeraze/meshmonitor/pull/2000))
- **Add HAM Licensed checkbox to Node Identity settings** — Restores the missing HAM license checkbox in node identity configuration. Fixes [#1998](https://github.com/Yeraze/meshmonitor/issues/1998) ([#1999](https://github.com/Yeraze/meshmonitor/pull/1999))
- **Add location sharing status to channel overview** — Channel overview now shows whether location sharing is enabled per channel. Fixes [#1985](https://github.com/Yeraze/meshmonitor/issues/1985) ([#1986](https://github.com/Yeraze/meshmonitor/pull/1986))

### Bug Fixes
- **Fix rate limiter IPv4-mapped IPv6 subnet masking** — All IPv4 clients were sharing a single rate limit bucket because the default `ipKeyGenerator` applied a `/56` subnet mask to `::ffff:x.x.x.x` addresses, zeroing out the IPv4 data. Each IPv4 client now gets its own bucket. Fixes [#1980](https://github.com/Yeraze/meshmonitor/issues/1980) ([#2001](https://github.com/Yeraze/meshmonitor/pull/2001))
- **Fix NodeInfo broadcasting settings not saving** — Added NodeInfo broadcast settings to the validKeys whitelist so they persist correctly. Fixes [#1989](https://github.com/Yeraze/meshmonitor/issues/1989) ([#1990](https://github.com/Yeraze/meshmonitor/pull/1990))

### Documentation
- **Add Community Add-ons section** — New documentation for community add-ons including the AI Responder ([#1987](https://github.com/Yeraze/meshmonitor/pull/1987))

### Dependencies
- Bump @typescript-eslint/eslint-plugin from 8.55.0 to 8.56.0 ([#1994](https://github.com/Yeraze/meshmonitor/pull/1994))
- Bump development dependencies group with 2 updates ([#1991](https://github.com/Yeraze/meshmonitor/pull/1991))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.6.5...v3.6.6


## [3.6.5] - 2026-02-21

## What's Changed

### Features
- **Allow disabling rate limits via environment variables** — Set `RATE_LIMIT_API`, `RATE_LIMIT_AUTH`, or `RATE_LIMIT_MESSAGES` to `unlimited`, `0`, or `-1` to disable rate limiting for users behind authenticating reverse proxies or on private networks ([#1981](https://github.com/Yeraze/meshmonitor/pull/1981))

### Bug Fixes
- **Fix ignored_nodes.nodeNum BIGINT overflow** — Upgraded `ignored_nodes.nodeNum` from INTEGER to BIGINT for PostgreSQL/MySQL to support full unsigned 32-bit Meshtastic node numbers. Fixes [#1973](https://github.com/Yeraze/meshmonitor/issues/1973) ([#1975](https://github.com/Yeraze/meshmonitor/pull/1975))
- **Fix telemetry icons flickering on map load** — Prevent telemetry cache invalidation from clearing cached data, preserving stale data over empty data during cache transitions ([#1974](https://github.com/Yeraze/meshmonitor/pull/1974))
- **Fix auto-upgrade sidecar port mapping loss** — Simplified the auto-upgrade sidecar script to prevent Docker port mappings from being lost during upgrades ([#1977](https://github.com/Yeraze/meshmonitor/pull/1977))
- **Fix nodes with default shortName falsely classified as incomplete** — Nodes using the default Meshtastic short name are no longer hidden by the "hide incomplete nodes" filter ([#1972](https://github.com/Yeraze/meshmonitor/pull/1972))
- **Fix filter popup Reset All button** — The Reset All button in the filter popup now correctly resets all filters ([#1971](https://github.com/Yeraze/meshmonitor/pull/1971))
- **Fix premature new node notifications** — New node notifications are now deferred until node info is fully populated, preventing notifications with missing data ([#1970](https://github.com/Yeraze/meshmonitor/pull/1970))
- **Fix map preference persistence** — `showAccuracyRegions` and `showEstimatedPositions` map settings now persist across page reloads ([#1969](https://github.com/Yeraze/meshmonitor/pull/1969))
- **Remove incorrect "Desktop Only" label from packet monitor** — The packet monitor works on all platforms, not just desktop ([#1983](https://github.com/Yeraze/meshmonitor/pull/1983))
- **Fix MySQL migration idempotency** — Fixed MySQL migrations 061 and 077 to correctly detect existing columns and avoid duplicate column/primary key errors ([#1982](https://github.com/Yeraze/meshmonitor/pull/1982))

### CI/Infrastructure
- **Add Node.js 25.x to CI test matrix** ([#1979](https://github.com/Yeraze/meshmonitor/pull/1979))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.6.4...v3.6.5

## [3.6.4] - 2026-02-20

## What's Changed

### Bug Fixes
- Upgrade telemetry packetId to BIGINT for PostgreSQL/MySQL ([#1967](https://github.com/Yeraze/meshmonitor/pull/1967)) - Fixes [#1964](https://github.com/Yeraze/meshmonitor/issues/1964)
- Resolve MySQL/PostgreSQL node loss during init config sync ([#1965](https://github.com/Yeraze/meshmonitor/pull/1965))
- Pre-populate MeshCore connection form from env vars ([#1963](https://github.com/Yeraze/meshmonitor/pull/1963)) - Fixes [#1960](https://github.com/Yeraze/meshmonitor/issues/1960)
- Replace GPL session store and add MySQL URL detection ([#1961](https://github.com/Yeraze/meshmonitor/pull/1961))
- Add processing delays to config import for reliable LoRa preset application ([#1958](https://github.com/Yeraze/meshmonitor/pull/1958))
- Add DHCP client and networking service enablement to LXC template ([#1956](https://github.com/Yeraze/meshmonitor/pull/1956))

### Tests
- Add database backing consistency test across SQLite/PostgreSQL/MySQL ([#1966](https://github.com/Yeraze/meshmonitor/pull/1966))
- Fix flaky DB backing consistency test node count check ([#1968](https://github.com/Yeraze/meshmonitor/pull/1968))

### Other
- Fix inaccuracies in Proxmox LXC deployment guide ([#1957](https://github.com/Yeraze/meshmonitor/pull/1957))
- Translations update from Hosted Weblate - Russian ([#1959](https://github.com/Yeraze/meshmonitor/pull/1959))

### Issues Resolved
- [#1964](https://github.com/Yeraze/meshmonitor/issues/1964) - Telemetry insert failures on PostgreSQL due to packetId overflow
- [#1960](https://github.com/Yeraze/meshmonitor/issues/1960) - MeshCore connection settings not pre-populated from env vars

## [3.6.3] - 2026-02-19

## What's Changed

### Features
- Differentiate own vs others' tapback reactions by color ([#1950](https://github.com/Yeraze/meshmonitor/pull/1950))

### Bug Fixes
- Add networking support to LXC template ([#1954](https://github.com/Yeraze/meshmonitor/pull/1954)) - Fixes [#1672](https://github.com/Yeraze/meshmonitor/issues/1672)
- Consistent map pin click centering and popup positioning ([#1953](https://github.com/Yeraze/meshmonitor/pull/1953))
- Use actual data tables for node packet type distribution ([#1952](https://github.com/Yeraze/meshmonitor/pull/1952))
- Increase auto-responder script timeout from 10s to 30s ([#1942](https://github.com/Yeraze/meshmonitor/pull/1942))

### Performance
- Add server-side in-memory cache for link previews ([#1944](https://github.com/Yeraze/meshmonitor/pull/1944))

### Other
- Update deployment guide for accuracy ([#1946](https://github.com/Yeraze/meshmonitor/pull/1946))
- Clean up LXC template build workflow release notes ([#1945](https://github.com/Yeraze/meshmonitor/pull/1945))
- Translations update from Hosted Weblate - Russian ([#1943](https://github.com/Yeraze/meshmonitor/pull/1943))

### Issues Resolved
- [#1672](https://github.com/Yeraze/meshmonitor/issues/1672) - LXC deployment image/scenario on PM 9.1
- [#1929](https://github.com/Yeraze/meshmonitor/issues/1929) - Short name incorrect
- [#1934](https://github.com/Yeraze/meshmonitor/issues/1934) - Stations with icons as short name don't update on map
- [#1936](https://github.com/Yeraze/meshmonitor/issues/1936) - Rounding to integers in graphs is still not fully fixed
- [#1949](https://github.com/Yeraze/meshmonitor/issues/1949) - Window off screen again
- [#1951](https://github.com/Yeraze/meshmonitor/issues/1951) - Traceroute results

## [3.6.2] - 2026-02-18

## What's Changed in v3.6.2

### Bug Fixes

- **fix: hide Show MeshCore toggle when disabled and persist its state** - The "Show MeshCore" checkbox in the map Features panel was always visible regardless of `MESHCORE_ENABLED` setting, and its state was never saved. Now properly hidden when MeshCore is disabled and persists across page loads. ([#1940](https://github.com/Yeraze/meshmonitor/pull/1940))
- **fix: prevent fractional values in integer telemetry graphs** ([#1939](https://github.com/Yeraze/meshmonitor/pull/1939), [#1936](https://github.com/Yeraze/meshmonitor/issues/1936))
- **fix: memoize map marker icons to prevent position update interference** ([#1938](https://github.com/Yeraze/meshmonitor/pull/1938))
- **fix: render emoji short names as HTML overlay on map markers** ([#1937](https://github.com/Yeraze/meshmonitor/pull/1937), [#1934](https://github.com/Yeraze/meshmonitor/issues/1934))
- **fix: add BASE_URL support to MeshCore API endpoints** ([#1935](https://github.com/Yeraze/meshmonitor/pull/1935))
- **fix: derive short name from last 4 hex chars of node ID to match Meshtastic convention** ([#1932](https://github.com/Yeraze/meshmonitor/pull/1932), [#1929](https://github.com/Yeraze/meshmonitor/issues/1929))
- **fix: position history endpoint nodeId parsing and pagination** ([#1931](https://github.com/Yeraze/meshmonitor/pull/1931))
- **fix: increase auto-responder and script test timeout from 10s to 30s** - All automation script execution paths (auto-responder, timer, geofence, and the UI "Test" popup) now use a consistent 30-second timeout. ([#1942](https://github.com/Yeraze/meshmonitor/pull/1942))

### New Features

- **feat: add V1 API position history endpoint** ([#1930](https://github.com/Yeraze/meshmonitor/pull/1930))

### Database Migration

This release includes **migration 074** which adds the `show_meshcore_nodes` column to `user_map_preferences`. This migration runs automatically on startup for SQLite, PostgreSQL, and MySQL.

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.6.1...v3.6.2

---

## [3.6.1] - 2026-02-17

## What's Changed

### Features
- Add feature emojis to `{FEATURES}` token and rename popup button ([#1923](https://github.com/Yeraze/meshmonitor/pull/1923))
- Add StatusMessage and TrafficManagement module config ([#1925](https://github.com/Yeraze/meshmonitor/pull/1925))
- Add Source filter to audit log page to separate UI vs API token events ([#1926](https://github.com/Yeraze/meshmonitor/pull/1926))

### Fixes
- Prevent MeshCore Companion corruption from repeater auto-detection ([#1924](https://github.com/Yeraze/meshmonitor/pull/1924))
- Live backend preview for auto-announce and complete feature emoji legend ([#1927](https://github.com/Yeraze/meshmonitor/pull/1927))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.6.0...v3.6.1

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.6.0] - 2026-02-16

## What's Changed

### New Features
- **Auto-Ping automation** — A new DM-command driven ping feature lets mesh users test connectivity and measure latency. Users DM `ping N` to start pings with ACK/NAK/timeout tracking and receive a summary with min/avg/max latency. Admins configure interval, max pings, and timeout in the Automation tab. ([#1917](https://github.com/Yeraze/meshmonitor/pull/1917), closes [#1894](https://github.com/Yeraze/meshmonitor/issues/1894))
- **Telemetry packet ID tracking** — Telemetry records now include `packetId` from the originating mesh packet, enabling API consumers to de-duplicate data received via multiple mesh paths. ([#1921](https://github.com/Yeraze/meshmonitor/pull/1921))

### Improvements
- **Virtual Node firmware branding** — VN connections now report firmware as `2.6.6-MM3.6.0`, identifying the connection as a Virtual Node running on MeshMonitor. ([#1920](https://github.com/Yeraze/meshmonitor/pull/1920))
- **Virtual Node channel stability** — Fixed `configComplete` broadcasts during physical radio reconnection causing VN clients to lose their channel list. Disabled channel slots (role=0) are now sent to match real device behavior. ([#1920](https://github.com/Yeraze/meshmonitor/pull/1920))
- **Poll/unread optimization** — Batch queries for `/api/poll` and `/api/unread-counts` reduce database load with MySQL support. ([#1909](https://github.com/Yeraze/meshmonitor/pull/1909))
- **Automation documentation** — Added missing docs for Auto-Ping, Auto Key Management, and Ignored Nodes. ([#1918](https://github.com/Yeraze/meshmonitor/pull/1918))

### Bug Fixes
- **Packet distribution portnum total** — Portnum filter now correctly applies to total count in the packet distribution API. ([#1919](https://github.com/Yeraze/meshmonitor/pull/1919))
- **Mobile infinite scroll** — Fixed infinite scroll and always-visible virtual channels on mobile. ([#1907](https://github.com/Yeraze/meshmonitor/pull/1907), closes [#1908](https://github.com/Yeraze/meshmonitor/issues/1908))
- **Hide accuracy region for overridden positions** — Position accuracy indicators no longer show for manually overridden node positions. ([#1910](https://github.com/Yeraze/meshmonitor/pull/1910))

### Dependencies
- Bump serialport from 12.0.0 to 13.0.0 ([#1915](https://github.com/Yeraze/meshmonitor/pull/1915))
- Bump @serialport/parser-readline from 12.0.0 to 13.0.0 ([#1913](https://github.com/Yeraze/meshmonitor/pull/1913))
- Bump production dependencies (jose, jiti, sass, sharp) ([#1911](https://github.com/Yeraze/meshmonitor/pull/1911))
- Bump @typescript-eslint/eslint-plugin ([#1916](https://github.com/Yeraze/meshmonitor/pull/1916))
- Bump @typescript-eslint/parser from 8.54.0 to 8.55.0 ([#1912](https://github.com/Yeraze/meshmonitor/pull/1912))
- Bump jsdom from 28.0.0 to 28.1.0 ([#1914](https://github.com/Yeraze/meshmonitor/pull/1914))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.5.1...v3.6.0

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.5.1] - 2026-02-15

## What's Changed

### Bug Fixes
- **Fix remote admin for ignore/favorite node toggle** — The dedicated ignore/favorite methods now support remote nodes by obtaining session passkeys and routing via `sendAdminCommand`, matching the existing AdminCommandsTab pattern. ([#1904](https://github.com/Yeraze/meshmonitor/pull/1904), closes [#1901](https://github.com/Yeraze/meshmonitor/issues/1901))
- **Hide private key on Info page** — Private key is now hidden by default with a toggle visibility button. ([#1900](https://github.com/Yeraze/meshmonitor/pull/1900))
- **Use apprise venv python for MeshCore bridge and scripts** — Fixes script execution in environments where the system Python differs from the venv. ([#1899](https://github.com/Yeraze/meshmonitor/pull/1899))
- **Hide MeshCore sidebar when MESHCORE_ENABLED is not set** — The MeshCore sidebar entry no longer appears when the feature is disabled. ([#1893](https://github.com/Yeraze/meshmonitor/pull/1893))

### New Features
- **Per-portnum node distribution chart on Info page** — Adds more detailed statistics to the packet distribution diagrams. ([#1902](https://github.com/Yeraze/meshmonitor/pull/1902), closes [#1891](https://github.com/Yeraze/meshmonitor/issues/1891))
- **RayHunter monitor script in script gallery** — New community script for RayHunter monitoring. ([#1895](https://github.com/Yeraze/meshmonitor/pull/1895))
- **Server-node clock offset telemetry** — Tracks clock drift between the server and the connected node. ([#1889](https://github.com/Yeraze/meshmonitor/pull/1889))

### Maintenance
- **Update protobufs to v2.7.19** — Adds `TRAFFICMANAGEMENT_CONFIG` support. ([#1903](https://github.com/Yeraze/meshmonitor/pull/1903))
- **Translation updates** — Russian translations updated via Weblate. ([#1892](https://github.com/Yeraze/meshmonitor/pull/1892))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.5.0...v3.5.1

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.5.0] - 2026-02-13

## What's New

MeshMonitor v3.5.0 is a milestone release introducing **experimental MeshCore protocol support**, along with AutoTraceroute scheduling improvements, Remote Admin UI enhancements, and several bug fixes.

### Experimental MeshCore Protocol Support

MeshMonitor can now connect to **MeshCore** repeaters and clients via serial port, enabling monitoring and messaging with MeshCore-based mesh networks alongside standard Meshtastic nodes.

- **Serial port connectivity** to MeshCore repeaters and clients
- **Node discovery and tracking** for MeshCore devices on the map
- **Two-way messaging** between MeshMonitor and MeshCore nodes
- **Contact management** with automatic discovery

MeshCore support is experimental and requires a compatible MeshCore device connected via serial port. For more information, visit [meshcore.co](https://meshcore.co).

([#1777](https://github.com/Yeraze/meshmonitor/pull/1777), [#1880](https://github.com/Yeraze/meshmonitor/pull/1880))

### Features
- **AutoTraceroute & Remote Admin time window scheduling** — Restrict scans to specific hours (e.g., off-peak 22:00–06:00) with overnight wrapping support ([#1871](https://github.com/Yeraze/meshmonitor/pull/1871), [#1872](https://github.com/Yeraze/meshmonitor/pull/1872))
- **Remote Admin icon and filter on map node list** — Quickly identify and filter nodes with remote admin access ([#1868](https://github.com/Yeraze/meshmonitor/pull/1868))
- **Show successful nodes first in Remote Admin Scanner log** — Improved scan log readability ([#1870](https://github.com/Yeraze/meshmonitor/pull/1870))
- **Expand system tokens in Auto Responder HTTP URLs** — Use tokens like `{NODE_ID}`, `{SNR}`, etc. in HTTP action URLs ([#1867](https://github.com/Yeraze/meshmonitor/pull/1867), [#1865](https://github.com/Yeraze/meshmonitor/issues/1865))
- **LLM Bridge user script** — New community script for connecting LLMs to your mesh ([#1878](https://github.com/Yeraze/meshmonitor/pull/1878), [#1876](https://github.com/Yeraze/meshmonitor/issues/1876))
- **Highlight selected node during traceroute** — Pulsing glow on the selected node on the map ([#1847](https://github.com/Yeraze/meshmonitor/pull/1847))
- **Compact packet charts on Info tab** — Combined charts into compact sections ([#1846](https://github.com/Yeraze/meshmonitor/pull/1846), [#1833](https://github.com/Yeraze/meshmonitor/issues/1833))
- **Gist support for User Scripts Gallery** — Plus Earthquake Alerts script ([#1845](https://github.com/Yeraze/meshmonitor/pull/1845), [#1804](https://github.com/Yeraze/meshmonitor/issues/1804))
- **Combined BLE & WiFi paxcounter graph** — Dual-line graph ([#1843](https://github.com/Yeraze/meshmonitor/pull/1843))
- **Compact node list cards and tighter popups** ([#1842](https://github.com/Yeraze/meshmonitor/pull/1842), [#1834](https://github.com/Yeraze/meshmonitor/issues/1834))
- **Document relayNode in V1 API and serve OpenAPI spec publicly** ([#1855](https://github.com/Yeraze/meshmonitor/pull/1855))
- **Local node hint banner on Remote Admin page** ([#1854](https://github.com/Yeraze/meshmonitor/pull/1854))

### Bug Fixes
- **Tapback DM routing fix** — Tapback emoji reactions now correctly stay on the original channel instead of being sent as DMs ([#1885](https://github.com/Yeraze/meshmonitor/pull/1885))
- **Outgoing message timestamp fix** — Timestamps update to node time on ACK receipt ([#1884](https://github.com/Yeraze/meshmonitor/pull/1884), [#1877](https://github.com/Yeraze/meshmonitor/issues/1877))
- **Default auto-traceroute interval changed from 3 to 15 minutes** ([#1883](https://github.com/Yeraze/meshmonitor/pull/1883), [#1875](https://github.com/Yeraze/meshmonitor/issues/1875))
- **Persist Auto Acknowledge pattern testing text** ([#1881](https://github.com/Yeraze/meshmonitor/pull/1881), [#1879](https://github.com/Yeraze/meshmonitor/issues/1879))
- **Remove duplicate emoji from Sky and Sea Alert script name** ([#1882](https://github.com/Yeraze/meshmonitor/pull/1882))
- **AutoTraceroute schedule settings race condition** ([#1872](https://github.com/Yeraze/meshmonitor/pull/1872))
- **MFA verification broken on SQLite** — Missing columns in SELECT queries ([#1831](https://github.com/Yeraze/meshmonitor/pull/1831), [#1828](https://github.com/Yeraze/meshmonitor/issues/1828))
- **Double-issuer in MFA otpauth URI** ([#1831](https://github.com/Yeraze/meshmonitor/pull/1831))
- **Snapshot node positions at traceroute time** — Fix moving node rendering on traceroute maps ([#1864](https://github.com/Yeraze/meshmonitor/pull/1864), [#1862](https://github.com/Yeraze/meshmonitor/issues/1862))
- **Broadcast outgoing text messages to virtual node clients** ([#1863](https://github.com/Yeraze/meshmonitor/pull/1863), [#1859](https://github.com/Yeraze/meshmonitor/issues/1859))
- **Always verify auto_traceroute_nodes enabled column on startup** ([#1861](https://github.com/Yeraze/meshmonitor/pull/1861), [#1860](https://github.com/Yeraze/meshmonitor/issues/1860))
- **Improve map node popup grid layout** for consistent positioning ([#1851](https://github.com/Yeraze/meshmonitor/pull/1851), [#1841](https://github.com/Yeraze/meshmonitor/issues/1841))
- **Include network and telemetry configs in Load All button** ([#1854](https://github.com/Yeraze/meshmonitor/pull/1854), [#1852](https://github.com/Yeraze/meshmonitor/issues/1852))
- **Always show local node in Auto Time Sync node list** ([#1848](https://github.com/Yeraze/meshmonitor/pull/1848))

### Documentation
- Add MeshCore feature documentation ([#1880](https://github.com/Yeraze/meshmonitor/pull/1880))
- Add Auto Time Sync section to automation documentation ([#1874](https://github.com/Yeraze/meshmonitor/pull/1874))
- Update API docs and schema for traceroute position snapshots ([#1866](https://github.com/Yeraze/meshmonitor/pull/1866))

### Translations
- Russian translation updates via Weblate ([#1856](https://github.com/Yeraze/meshmonitor/pull/1856), [#1869](https://github.com/Yeraze/meshmonitor/pull/1869))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.9...v3.5.0

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)

---

## Installation

**Docker (recommended):**
```bash
docker run -d \
  --name meshmonitor \
  -p 8080:3001 \
  -v meshmonitor-data:/data \
  ghcr.io/yeraze/meshmonitor:3.5.0
```

**Helm:**
```bash
helm repo add meshmonitor https://yeraze.github.io/meshmonitor
helm install meshmonitor meshmonitor/meshmonitor --version 3.5.0
```

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.13] - 2026-02-12

## What's New

### Features
- **Time window schedule for Auto Traceroute & Remote Admin Scanner** — Restrict these features to specific time windows (e.g., only scan during off-peak hours 22:00-06:00). Supports overnight wrapping. ([#1871](https://github.com/Yeraze/meshmonitor/pull/1871), [#1872](https://github.com/Yeraze/meshmonitor/pull/1872))
- **Remote Admin icon and filter on map node list** — Quickly identify and filter nodes with remote admin access on the map ([#1868](https://github.com/Yeraze/meshmonitor/pull/1868))
- **Show successful nodes first in Remote Admin Scanner log** — Improved scan log readability by sorting successful results to the top ([#1870](https://github.com/Yeraze/meshmonitor/pull/1870))
- **Expand system tokens in Auto Responder HTTP URLs** — Use tokens like `{NODE_ID}`, `{SNR}`, etc. in HTTP action URLs ([#1867](https://github.com/Yeraze/meshmonitor/pull/1867), [#1865](https://github.com/Yeraze/meshmonitor/issues/1865))

### Bug Fixes
- **Snapshot node positions at traceroute time** — Fix moving node rendering on traceroute maps by capturing positions when traceroutes are recorded ([#1864](https://github.com/Yeraze/meshmonitor/pull/1864), [#1862](https://github.com/Yeraze/meshmonitor/issues/1862))
- **Broadcast outgoing text messages to virtual node clients** — Virtual node clients now receive outgoing messages ([#1863](https://github.com/Yeraze/meshmonitor/pull/1863), [#1859](https://github.com/Yeraze/meshmonitor/issues/1859))
- **Always verify auto_traceroute_nodes enabled column on startup** — Fix inability to enable auto traceroute on some installations ([#1861](https://github.com/Yeraze/meshmonitor/pull/1861), [#1860](https://github.com/Yeraze/meshmonitor/issues/1860))

### Documentation
- Update API docs and schema for traceroute position snapshots ([#1866](https://github.com/Yeraze/meshmonitor/pull/1866))

### Translations
- Russian translation updates via Weblate ([#1869](https://github.com/Yeraze/meshmonitor/pull/1869))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.12...v3.4.13

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.12] - 2026-02-11

## What's Changed

### Bug Fixes
- fix: improve map node popup grid layout for consistent positioning ([#1851](https://github.com/Yeraze/meshmonitor/pull/1851)) — closes [#1841](https://github.com/Yeraze/meshmonitor/issues/1841)
- fix: Load All button missing network and telemetry configs ([#1854](https://github.com/Yeraze/meshmonitor/pull/1854)) — closes [#1852](https://github.com/Yeraze/meshmonitor/issues/1852)
  - Include network and telemetry configs in Remote Admin "Load All" button
  - Add telemetry to local node load-config type map
  - Add local node hint banner on Remote Admin page directing to Device Configuration

### Features
- feat: document relayNode in V1 API and serve OpenAPI spec publicly ([#1855](https://github.com/Yeraze/meshmonitor/pull/1855))
  - Document `relayNode` and other undocumented fields in OpenAPI spec
  - Make `openapi.json` and `openapi.yaml` accessible without authentication

### Translations
- Translations update from Hosted Weblate — Russian ([#1856](https://github.com/Yeraze/meshmonitor/pull/1856))

### Maintenance
- chore: bump version to 3.4.12 ([#1858](https://github.com/Yeraze/meshmonitor/pull/1858))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.11...v3.4.12

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.11] - 2026-02-09

## What's Changed

### Features
- **Highlight selected node during traceroute** - Adds a pulsing glow to the selected node on the map during traceroute ([#1847](https://github.com/Yeraze/meshmonitor/pull/1847), closes [#1841](https://github.com/Yeraze/meshmonitor/issues/1841))
- **Compact packet charts on Info tab** - Combines packet charts into compact sections ([#1846](https://github.com/Yeraze/meshmonitor/pull/1846), closes [#1833](https://github.com/Yeraze/meshmonitor/issues/1833))
- **Gist support for User Scripts Gallery** - Add gist support to the gallery and include an Earthquake Alerts script ([#1845](https://github.com/Yeraze/meshmonitor/pull/1845), closes [#1804](https://github.com/Yeraze/meshmonitor/issues/1804))
- **Combined BLE & WiFi paxcounter graph** - Merge BLE and WiFi paxcounter data into a single dual-line graph ([#1843](https://github.com/Yeraze/meshmonitor/pull/1843))
- **Compact node list cards and tighter popups** - More compact node list layout and tighter map popups ([#1842](https://github.com/Yeraze/meshmonitor/pull/1842), closes [#1834](https://github.com/Yeraze/meshmonitor/issues/1834))

### Bug Fixes
- **Always show local node in Auto Time Sync node list** ([#1848](https://github.com/Yeraze/meshmonitor/pull/1848))

### Maintenance
- Fix reverse proxy and OIDC system test port mismatch (8081 → 8080) ([#1849](https://github.com/Yeraze/meshmonitor/pull/1849))

### Dependency Updates
- Bump @eslint/js from 9.39.2 to 10.0.1 ([#1840](https://github.com/Yeraze/meshmonitor/pull/1840))
- Bump jsdom from 27.4.0 to 28.0.0 ([#1839](https://github.com/Yeraze/meshmonitor/pull/1839))
- Bump puppeteer from 24.36.1 to 24.37.2 ([#1838](https://github.com/Yeraze/meshmonitor/pull/1838))
- Bump eslint from 9.39.2 to 10.0.0 ([#1837](https://github.com/Yeraze/meshmonitor/pull/1837))
- Bump production dependencies group with 5 updates ([#1836](https://github.com/Yeraze/meshmonitor/pull/1836))
- Bump development dependencies group with 2 updates ([#1835](https://github.com/Yeraze/meshmonitor/pull/1835))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.10...v3.4.11

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.10] - 2026-02-08

## MeshMonitor v3.4.10 - Hotfix: MFA verification on SQLite

### Bug Fixes

- **MFA verification broken on SQLite** (#1831) - The SQLite fallback UserModel SELECT queries were missing `mfa_enabled`, `mfa_secret`, and `mfa_backup_codes` columns, causing MFA setup verification and login to fail with a 400 error. All five query methods (`findById`, `findByUsername`, `findByOIDCSubject`, `findAll`, `findByEmail`) are now fixed.
- **Double-issuer in otpauth URI** (#1831) - The QR code for authenticator apps showed `MeshMonitor:MeshMonitor:username` instead of `MeshMonitor:username`.

### Full Changelog
- #1831 - fix: MFA verification broken on SQLite - missing columns in SELECT queries

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.9] - 2026-02-08

## v3.4.9 — Hotfix Release

This is a hotfix release addressing two bugs discovered after v3.4.8.

### Bug Fixes

- **MFA operations fail on SQLite** — Two-factor authentication setup, enable, disable, and backup code operations failed on SQLite (the default database) with "Auth repository not initialized". MFA now works correctly on all database backends. — #1829 (closes #1828)
- **News popup dismiss checkbox not persisting** — The dismiss checkbox in the news popup was not saving correctly. — #1827

### Full Changelog

https://github.com/Yeraze/meshmonitor/compare/v3.4.8...v3.4.9

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.8] - 2026-02-08

## What's New in v3.4.8

### Two-Factor Authentication (MFA)
TOTP-based two-factor authentication for user accounts. Set up with any authenticator app (Google Authenticator, Authy, etc.), with 10 single-use backup codes for recovery. Admins can disable MFA for other users if needed.

### Auto-Acknowledge Enhancements
- **Per-channel control** — enable/disable auto-ack on individual channels and direct messages
- **Tapback & text reply modes** — independent toggles for emoji reactions and text responses, each with separate direct/multi-hop settings
- **Always use DM** — send responses as direct messages even when triggered by channel messages
- **Sample message preview** — live preview of templates with example token values

### Position History Line Style
Choose between linear (straight) and spline (curved) line styles for position history tracks on the map.

### News Popup UX Improvements
Bulk dismiss, version-gated news items, and improved popup layout.

### Bug Fixes
- Fixed traceroute history always showing empty on PostgreSQL/MySQL deployments

---

## Pull Requests

- [#1815](https://github.com/Yeraze/meshmonitor/pull/1815) feat: separate Direct and Multi-hop settings for Auto Acknowledge
- [#1817](https://github.com/Yeraze/meshmonitor/pull/1817) fix: traceroute history always empty on PostgreSQL/MySQL
- [#1818](https://github.com/Yeraze/meshmonitor/pull/1818) feat: add TOTP-based two-factor authentication (MFA)
- [#1822](https://github.com/Yeraze/meshmonitor/pull/1822) feat: add position history line style setting
- [#1824](https://github.com/Yeraze/meshmonitor/pull/1824) feat: improve news popup UX with bulk dismiss and version gating
- [#1825](https://github.com/Yeraze/meshmonitor/pull/1825) docs: add auto-ack features, MFA section, and security sidebar link
- [#1826](https://github.com/Yeraze/meshmonitor/pull/1826) chore: bump version to v3.4.8 with news update

## Issues Resolved

- [#1814](https://github.com/Yeraze/meshmonitor/issues/1814) [FEAT] Allow more granular fine-tuning of tapback/auto-acknowledge
- [#1816](https://github.com/Yeraze/meshmonitor/issues/1816) [FEAT] 2 Factor Auth for admin user (TOTP)
- [#1820](https://github.com/Yeraze/meshmonitor/issues/1820) [FEAT] semicircles in position history must die!
- [#1823](https://github.com/Yeraze/meshmonitor/issues/1823) [BUG] Auto Acknowledge - Tapback and Reply too fast and getting rate limited

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.7] - 2026-02-06

## What's Changed

### New Features

- **Auto Time Sync** — Automatically sync server time to nodes without NTP/GPS capability. Supports configurable intervals, expiration hours, and node filtering. Available in the Automation tab. (#1807)

- **Persistent Ignored Nodes** — Ignored nodes are now stored in a dedicated database table and survive database pruning. Fixes #1796. (#1801)

### Bug Fixes

- **Fix traceroute scheduler timer leaks** — Prevent timer leaks when auto-traceroute scheduler is restarted, and enforce 30-second minimum interval between traceroute sends to respect Meshtastic firmware rate limits. Fixes #1805. (#1806)

- **Fix verifyResponse checkbox** — The "Verify Response" checkbox for geofence triggers and auto-responders was being ignored. DMs now correctly use 1 attempt when disabled or 3 attempts when enabled. (#1808)

- **Fix map popup positioning** — Improved map popup positioning and traceroute behavior. Fixes #1798. (#1803)

- **Rename "Most Active Node" to "Most Recently Heard"** — The dashboard label now accurately reflects what the metric shows. Fixes #1800. (#1802)

### Translations

- Translation updates from Hosted Weblate (#1799)

## Issues Resolved

- #1805 - [BUG] Auto-Traceroute sends traceroute requests too frequently
- #1800 - [BUG] node diagrams and most active node mismatch  
- #1798 - [BUG] position of node popup on map not fully fixed
- #1796 - [BUG] Logic Deadlock: Ignored nodes are permanently lost after Database Pruning

## Pull Requests

- #1801 - feat: persistent ignored nodes list
- #1802 - fix: rename 'Most Active Node' to 'Most Recently Heard'
- #1803 - fix: improve map popup positioning and traceroute behavior
- #1806 - Fix traceroute scheduler timer leaks and enforce minimum send interval
- #1807 - feat: add Auto Time Sync feature for nodes without NTP/GPS
- #1808 - fix: respect verifyResponse setting for geofence and auto-responder
- #1799 - Translations update from Hosted Weblate

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.6...v3.4.7

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.6] - 2026-02-05

## What's Changed

### Bug Fixes

- **fix: Remote Admin fixed position sends 0,0 coordinates** — The Remote Admin handler was passing lat/lon in the position config message, but `Config.PositionConfig` has no coordinate fields in the protobuf. Coordinates are now correctly sent via a separate `set_fixed_position` admin message. Also removed an unnecessary 1-second delay between the two messages. ([#1793](https://github.com/Yeraze/meshmonitor/pull/1793))
- **fix: traceroute history missing bidirectional search on PostgreSQL/MySQL** — `getTraceroutesByNodes()` only searched one direction on non-SQLite backends, missing traceroutes stored in the reverse direction (e.g., via Virtual Node). ([#1795](https://github.com/Yeraze/meshmonitor/pull/1795))
- **fix: route scripts through Virtual Node to prevent connection conflicts** — Resolves [#1766](https://github.com/Yeraze/meshmonitor/issues/1766). ([#1792](https://github.com/Yeraze/meshmonitor/pull/1792))
- **fix: handle StatusMessageConfig module type gracefully** — Resolves [#1764](https://github.com/Yeraze/meshmonitor/issues/1764). ([#1787](https://github.com/Yeraze/meshmonitor/pull/1787))
- **fix: implement route segment queries for PostgreSQL/MySQL backends** ([#1785](https://github.com/Yeraze/meshmonitor/pull/1785))
- **fix: quote PostgreSQL column aliases in packet distribution query** ([#1784](https://github.com/Yeraze/meshmonitor/pull/1784))

### UI Improvements

- **ui: move packet distribution time range into chart box** ([#1786](https://github.com/Yeraze/meshmonitor/pull/1786))

### Translations

- Russian, German, French, Spanish, Norwegian Bokmål, Chinese (Simplified) translations updated via Weblate ([#1780](https://github.com/Yeraze/meshmonitor/pull/1780))

### Dependencies

- Bump `@rollup/rollup-linux-arm-gnueabihf` to 4.57.1 ([#1746](https://github.com/Yeraze/meshmonitor/pull/1746))
- Bump `@rollup/rollup-linux-arm64-musl` to 4.57.1 ([#1743](https://github.com/Yeraze/meshmonitor/pull/1743))
- Bump `pg` to 8.18.0 ([#1744](https://github.com/Yeraze/meshmonitor/pull/1744))
- Bump `maplibre-gl` to 5.17.0 ([#1741](https://github.com/Yeraze/meshmonitor/pull/1741))

### Issues Resolved

- [#1766](https://github.com/Yeraze/meshmonitor/issues/1766) — Testing geotrigger scripts
- [#1764](https://github.com/Yeraze/meshmonitor/issues/1764) — 3.4.4 failing to connect to node
- [#1790](https://github.com/Yeraze/meshmonitor/issues/1790) — Packet distribution charts not showing TRACEROUTE_APP packets

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.5...v3.4.6

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.5] - 2026-02-04

## What's Changed

### Features
- Add packet distribution charts to Info page (#1774)
- Make favorite nodes always visible regardless of age (#1775)
- Add tile server autodetect for Custom Tileset Manager (#1771)
- Update meshtastic protobufs to latest version (#1782)
  - New hardware models: WISMESH_TAP_V2, RAK3401, RAK6421, THINKNODE_M4, THINKNODE_M6, MESHSTICK_1262, TBEAM_1_WATT, T5_S3_EPAPER_PRO
  - New modem preset: LONG_TURBO
  - New PortNums: ALERT_APP, KEY_VERIFICATION_APP, STORE_FORWARD_PLUSPLUS_APP, NODE_STATUS_APP, RETICULUM_TUNNEL_APP, CAYENNE_APP

### Bug Fixes
- Preserve all config fields when saving in desktop setup (#1781) - fixes #1770
- Reduce CPU usage on mobile by optimizing status timer (#1778) - fixes #1769
- Fix node popup positioning when sidebar is expanded (#1776) - fixes #1768
- Handle single quotes and env vars in script test arguments (#1772)
- Use raw values for sats_in_view telemetry instead of averaging (#1767)
- Show info modal for Channel Database virtual channels (#1765)

### Documentation
- Add FAQ entry for emoji fonts in offline deployments (#1779)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.4...v3.4.5

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.4] - 2026-02-03

## What's Changed

### New Features

* **Channel Database Sort Order** - Drag-and-drop reordering to control decryption priority in [#1757](https://github.com/Yeraze/meshmonitor/pull/1757)
* **Channel Name Validation** - New "Enforce Name Validation" option for channel hash matching in [#1749](https://github.com/Yeraze/meshmonitor/pull/1749)
* **Clear Filter Buttons** - Quick filter clearing on Nodes and Messages tabs in [#1755](https://github.com/Yeraze/meshmonitor/pull/1755)
* **Script Test Feature** - Test automation trigger scripts directly from the UI in [#1754](https://github.com/Yeraze/meshmonitor/pull/1754)
* **{ONLINENODES} Token** - New token and node count chart for automations in [#1751](https://github.com/Yeraze/meshmonitor/pull/1751)

### Bug Fixes

* Fix GPS Satellites chart showing decimals on Y-axis in [#1760](https://github.com/Yeraze/meshmonitor/pull/1760)
* Support running as non-root user in Kubernetes in [#1759](https://github.com/Yeraze/meshmonitor/pull/1759)
* Only send position in exchange when node has valid position source in [#1756](https://github.com/Yeraze/meshmonitor/pull/1756)
* Add allowed_origins support to desktop app config in [#1737](https://github.com/Yeraze/meshmonitor/pull/1737)

### Improvements

* Use standard telemetry charts for system node metrics in [#1752](https://github.com/Yeraze/meshmonitor/pull/1752)

### Documentation

* Added Channel Database documentation for sort order and drag-and-drop reordering
* Added documentation for Enforce Name Validation option
* Added news entry for Channel Database improvements

### Dependencies

* Bump production dependencies in [#1739](https://github.com/Yeraze/meshmonitor/pull/1739)
* Bump development dependencies in [#1738](https://github.com/Yeraze/meshmonitor/pull/1738), [#1740](https://github.com/Yeraze/meshmonitor/pull/1740), [#1742](https://github.com/Yeraze/meshmonitor/pull/1742)

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.3...v3.4.4

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.3] - 2026-02-02

## Release v3.4.3

### Features
- feat: add `{TOTALNODES}` token for automation messages ([#1734](https://github.com/Yeraze/meshmonitor/pull/1734))
- feat: enhance position history with color gradient and clickable segments ([#1731](https://github.com/Yeraze/meshmonitor/pull/1731))
- feat: add position history duration slider ([#1727](https://github.com/Yeraze/meshmonitor/pull/1727))

### Bug Fixes
- fix: respect distance unit setting for position history speed display ([#1733](https://github.com/Yeraze/meshmonitor/pull/1733))
- fix: improve mobile landscape layout for sidebar and header ([#1732](https://github.com/Yeraze/meshmonitor/pull/1732))

### Issues Resolved
- [#1730](https://github.com/Yeraze/meshmonitor/issues/1730) - [BUG] incorrect value at {NODECOUNT}
- [#1245](https://github.com/Yeraze/meshmonitor/issues/1245) - [BUG] sidebar in landscape mode out of position on mobile devices

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.2...v3.4.3

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.2] - 2026-01-31

## What's Changed

### Features
- Add missing telemetry config options (deviceTelemetryEnabled, health metrics) ([#1715](https://github.com/Yeraze/meshmonitor/pull/1715)) - Closes [#1714](https://github.com/Yeraze/meshmonitor/issues/1714)
- Improve script execution logging for automations ([#1712](https://github.com/Yeraze/meshmonitor/pull/1712))
- Add tabs to map and node popups for better iOS scrolling ([#1709](https://github.com/Yeraze/meshmonitor/pull/1709))
- Add node filter to packet monitor ([#1704](https://github.com/Yeraze/meshmonitor/pull/1704))
- Add traceroute button to node popup on map ([#1702](https://github.com/Yeraze/meshmonitor/pull/1702))

### Bug Fixes
- Restore URL hash navigation for bookmarks and direct links ([#1716](https://github.com/Yeraze/meshmonitor/pull/1716))
- Always save position history regardless of precision changes ([#1710](https://github.com/Yeraze/meshmonitor/pull/1710))
- Preserve lastHeard during config sync to prevent incorrect timestamps ([#1707](https://github.com/Yeraze/meshmonitor/pull/1707))
- Preserve channel names when device sends empty names ([#1703](https://github.com/Yeraze/meshmonitor/pull/1703))

### Documentation
- Update Sky and Sea Alert script metadata ([#1713](https://github.com/Yeraze/meshmonitor/pull/1713))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.1...v3.4.2

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.1] - 2026-01-29

## What's Changed

### New Features
- **Spam Detection**: Added detection for nodes with excessive packet rates in the Security tab (#1696, closes #1690)
- **Script Arguments**: Added script arguments support for AutoResponder, Timer, and Geofence triggers with token expansion (#1691, closes #1685)
- **Geofence Enhancements**: 
  - Added "None" channel option and `{IP}` token for geofence triggers (#1686)
  - Added "Verify Response" option for geofence triggers (#1693)
- **Accuracy Regions**: Changed accuracy circles to rectangles for better GPS precision visualization (#1694, closes #1688)
- **Long Message Support**: Added automatic message breakup for long API messages (#1695, closes #1689)

### Bug Fixes
- **Phantom Telemetry**: Filter out phantom telemetry packets from packet log - these were internal device state updates incorrectly logged as TX packets (#1697)
- **Position History**: Fixed position history not working on PostgreSQL/MySQL backends (#1692)

### Other
- Translation updates from Weblate (#1674)

## Pull Requests
- #1698 - chore: bump version to 3.4.1
- #1697 - fix: filter phantom telemetry packets from packet log
- #1696 - feat: add spam detection for nodes with excessive packets
- #1695 - feat: add multi-message breakup for long API messages
- #1694 - feat: change accuracy circles to accuracy regions (rectangles)
- #1693 - feat: add Verify Response option to Geofence Triggers
- #1692 - fix: position history not working on PostgreSQL/MySQL backends
- #1691 - feat: add script arguments for AutoResponder, Timer, and Geofence triggers
- #1686 - feat: add "None" channel option and {IP} token for geofence triggers
- #1674 - Translations update from Hosted Weblate

## Issues Closed
- #1690 - [FEAT] AutoBan for Spam
- #1689 - [BUG] Long messages sent via the API get stuck pending
- #1688 - [FEAT] Show Accuracy as Rectangle on Map
- #1685 - [FEAT] Geofence / Script / Remote Admin

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.4.0...v3.4.1

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.4.0] - 2026-01-28

## What's New in v3.4.0

This release introduces **Geofence Triggers** - a powerful automation feature for location-based actions, along with **in-app node connection configuration** and several quality-of-life improvements.

### ✨ New Features

#### Geofence Triggers
Create automated responses when nodes enter, exit, or remain inside geographic areas. Define circular or polygon zones on an interactive map and trigger text messages or scripts when conditions are met.

- **Flexible Zone Shapes**: Draw circles or polygons directly on the map
- **Three Event Types**: Trigger on entry, exit, or periodically while inside
- **Node Filtering**: Monitor all nodes or select specific ones
- **Dynamic Responses**: Use tokens like `{LONG_NAME}`, `{GEOFENCE_NAME}`, `{DISTANCE_TO_CENTER}`
- **Routing Options**: Send to channels or as direct messages

#### Node Connection Configuration
Change your Meshtastic node's IP address directly from the UI - no container restart required.

- Click the **node name in the header** to open the Node Info modal
- Administrators can modify the connection IP address and port
- Changes persist until container restart
- Supports IP:port format (e.g., `192.168.1.100:4045`)

#### Other Improvements
- **Rebroadcast mode warnings** for Channel Database feature (#1679)
- **Edit functionality** for geofence triggers (#1677)
- **News feed improvements** - Only show new items, scroll to top on navigation (#1681, #1683)

### 🐛 Bug Fixes

- **Emoji tapback validation** - Improved emoji detection and input validation (#1678)
- **Packet log decryption** - Save decrypted_by and decrypted_channel_id properly (#1675)
- **Auto-traceroute jitter** - Add random jitter to prevent network bursts (#1673)
- **GPS coordinates links** - Updated helper links to latlong.net (#1680)

### 🌍 Translations
- Translation updates from Hosted Weblate (#1650)

---

## Pull Requests

- [#1683](https://github.com/Yeraze/meshmonitor/pull/1683): chore: bump version to 3.4.0 and add feature documentation
- [#1682](https://github.com/Yeraze/meshmonitor/pull/1682): feat: add Node Info modal with IP/port configuration
- [#1681](https://github.com/Yeraze/meshmonitor/pull/1681): fix: only show new news items instead of all unread items
- [#1680](https://github.com/Yeraze/meshmonitor/pull/1680): chore: update GPS coordinates helper links to latlong.net
- [#1679](https://github.com/Yeraze/meshmonitor/pull/1679): feat: add rebroadcast mode warnings for Channel Database feature
- [#1678](https://github.com/Yeraze/meshmonitor/pull/1678): fix: improve emoji detection and validate tapback emoji input
- [#1677](https://github.com/Yeraze/meshmonitor/pull/1677): feat: add edit functionality to geofence triggers
- [#1675](https://github.com/Yeraze/meshmonitor/pull/1675): fix: save decrypted_by and decrypted_channel_id in packet log
- [#1673](https://github.com/Yeraze/meshmonitor/pull/1673): fix: add random jitter to auto-traceroute scheduler
- [#1669](https://github.com/Yeraze/meshmonitor/pull/1669): feat: add geofence triggers to automation tab
- [#1650](https://github.com/Yeraze/meshmonitor/pull/1650): Translations update from Hosted Weblate

## Issues Closed

- [#1671](https://github.com/Yeraze/meshmonitor/issues/1671): [BUG] traceroute network bursts!
- [#1670](https://github.com/Yeraze/meshmonitor/issues/1670): [SUPPORT] Channel DB channels
- [#1555](https://github.com/Yeraze/meshmonitor/issues/1555): [FEAT] Allow for Radio Connection to change in the UI rather than Environment Variable

---

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.3.1...v3.4.0

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.3.1] - 2026-01-27

## Hotfix Release

### Bug Fixes
- **fix: add missing `enabled` column to `auto_traceroute_nodes` table** — Users whose SQLite supported `ALTER TABLE RENAME COLUMN` (most users) never got the `enabled` column from migration 048. This caused errors when setting up auto-traceroute. (#1665)
- **fix: correct `reset-admin.mjs` database path and account state** — Fixed wrong database path (`./data/` → `/data/`) and ensured the script also clears `is_active` and `password_locked` flags so reset accounts actually work. (#1667, #1658)
- **fix: extend `reset-admin.mjs` to support PostgreSQL and MySQL** — The script now auto-detects the database backend from `DATABASE_URL` and uses the correct driver and column names for each backend. (#1667)

### Documentation
- **docs: add Link Quality & Smart Hops documentation page** — New documentation explaining the Link Quality score (0–10) and Smart Hops rolling 24-hour min/avg/max graphs. (#1664)
- **docs: update FAQ for multi-database `reset-admin.mjs`** — Updated the password reset FAQ with PostgreSQL/MySQL examples and account unlock behavior. (#1667)

### Full Changelog
https://github.com/Yeraze/meshmonitor/compare/v3.3.0...v3.3.1

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.3.0] - 2026-01-27

## What's New in v3.3.0

### Features
- **User-specific permissions for virtual channels** - Virtual channels now support per-user View Map and Read permissions ([#1655](https://github.com/Yeraze/meshmonitor/pull/1655))
- **Emoji tapback reactions** - Single-emoji replies render as tapback pills instead of full message bubbles ([#1660](https://github.com/Yeraze/meshmonitor/pull/1660))
- **Sticky/pinned nodes in Messages tab** ([#1651](https://github.com/Yeraze/meshmonitor/pull/1651))

### Bug Fixes
- **Fix virtual node channel reset on restart** - Rebuild channel config from database instead of cache, preventing Android clients from losing channel names ([#1661](https://github.com/Yeraze/meshmonitor/pull/1661), [#1659](https://github.com/Yeraze/meshmonitor/pull/1659), [#1567](https://github.com/Yeraze/meshmonitor/issues/1567))
- **Fix map zoom with Show Traceroute** - Clicking a node with no traceroute now zooms to the node instead of doing nothing ([#1662](https://github.com/Yeraze/meshmonitor/pull/1662))
- **Fix node deselection on map** - Allow deselecting nodes by clicking again in map node list ([#1657](https://github.com/Yeraze/meshmonitor/pull/1657), [#1656](https://github.com/Yeraze/meshmonitor/issues/1656))
- **Improve Link Quality charts** for sparse data ([#1652](https://github.com/Yeraze/meshmonitor/pull/1652), [#1648](https://github.com/Yeraze/meshmonitor/pull/1648))
- **Hide accuracy circles/segments when traceroute is active** ([#1649](https://github.com/Yeraze/meshmonitor/pull/1649))
- **Support shorthand PSKs in Channel Database** ([#1644](https://github.com/Yeraze/meshmonitor/pull/1644), [#1642](https://github.com/Yeraze/meshmonitor/issues/1642))
- **Preserve disabled channels in database** ([#1643](https://github.com/Yeraze/meshmonitor/pull/1643), [#1640](https://github.com/Yeraze/meshmonitor/issues/1640))
- **Show correct encryption status in Device Channels view** ([#1646](https://github.com/Yeraze/meshmonitor/pull/1646), [#1641](https://github.com/Yeraze/meshmonitor/issues/1641))

### Other
- **Translations** - Russian translation update ([#1625](https://github.com/Yeraze/meshmonitor/pull/1625))
- **Docs** - Added Sky and Sea Alert to user scripts gallery ([#1645](https://github.com/Yeraze/meshmonitor/pull/1645))
- **Dependencies** - Updated recharts, express-session, react-router-dom, i18next, and others

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.2.5] - 2026-01-26

## What's Changed

### Features
- **Unified SaveBar Component** - Replaced individual Save buttons across 30+ settings components with a unified SaveBar that appears as a fixed bar at the bottom when changes are detected. Includes smooth slide-in animation, Save/Dismiss buttons, and support for multiple sections with unsaved changes. (#1628)
- **Remote Telemetry Configuration** - Added Telemetry Configuration section to Remote Admin's Module Configuration area, allowing remote configuration of Device, Environment, Air Quality, and Power telemetry settings. (#1612)
- **Transport Mechanism Tracking** - Enhanced packet logging to track full transport mechanism (Radio, MQTT Uplink, MQTT Downlink) instead of just via_mqtt boolean. (#1622, #1623)

### Bug Fixes
- **Virtual Node Message History** - Removed 10-message history replay on client connect to fix duplicate messages and incorrect hop counts on iOS clients. (#1610, #1621)
- **Message Action Icons** - Moved message action icons above the bubble to prevent overlap with hop count links. (#1616)
- **PostgreSQL/MySQL Packet Clear** - Fixed async support for clearing packet logs on PostgreSQL and MySQL databases. (#1620)
- **Docker Healthchecks** - Added curl to Docker container for proper healthcheck support. (#1614)
- **Dashboard Favorites** - Fixed rendering of Smart Hops and Link Quality on favorites dashboard. (#1607)

### Translations
- Updated translations from Hosted Weblate (#1611)

### Maintenance
- Version bump to 3.2.5 with Virtual Node CLI test fixes (#1618)

## Issues Closed
- #1619 - 'TransportMechanism' field is missing from packet_log table
- #1617 - Failed to clear packet logs
- #1615 - Quick action icons overlap with the hop count link
- #1608 - Channel messages error on virtual node
- #1589 - Remote Admin Telemetry Missing
- #1557 - Auto Responder scripts save successfully but disappear afterward

## Pull Requests
- #1628 - feat(ui): add unified SaveBar component for settings changes
- #1623 - refactor(packets): replace via_mqtt with full transport_mechanism enum
- #1622 - feat(packets): add via_mqtt column to packet_log table
- #1621 - fix(virtual-node): remove 10-message history replay on client connect
- #1620 - fix(api): add async support for clearing packet logs on PostgreSQL/MySQL
- #1618 - chore: bump version to 3.2.5 and fix Virtual Node CLI test
- #1616 - fix(ui): move message actions above bubble to prevent hop count overlap
- #1614 - fix(docker): add curl for container healthchecks
- #1612 - feat(admin): add telemetry configuration to remote admin
- #1611 - Translations update from Hosted Weblate
- #1610 - fix(virtual-node): improve message history replay for iOS clients
- #1607 - fix(dashboard): render Smart Hops and Link Quality favorites correctly

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.2.4...v3.2.5

---


## [3.2.4] - 2026-01-24

## What's Changed

### Features
- **Sidebar Pin Button** - Added a pin button to the sidebar that prevents it from auto-collapsing when clicking navigation items. Pin state persists across sessions. (#1604)
- **Virtual Node Message History** - Virtual node now sends the last 10 messages to connecting mobile apps, so you can see recent chat history immediately. (#1603)
- **Desktop Virtual Node Config** - Windows/macOS desktop app now supports `enable_virtual_node` and `virtual_node_allow_admin` config options in `config.json`. (#1605)
- **Purge Neighbors Button** - Added button to clear stale neighbor info from the Messages page. (#1595)

### Bug Fixes
- **Update Banner Auto-Dismiss** - Fixed the upgrade notification banner not auto-dismissing after 5 seconds due to a React callback reference issue. (#1604)
- **Security Config Save Disabled** - Temporarily disabled the security config save button in Remote Admin to prevent key loss. (#1602)

### Documentation
- **BLE Bridge Windows Docs** - Added documentation for Windows native EXE Bluetooth pairing. (#1594)

### Translations
- Updated translations from Hosted Weblate (#1596)

## Issues Closed
- #1600 - Virtual node does not return a list of messages to client
- #1599 - Update banner obscures interface elements
- #1598 - Sidebar collapses upon clicking an item
- #1597 - How to enable virtual node on Windows desktop client
- #1601 - Direct node sends all packets but not appear on map/list
- #1591 - Stuck neighbor info from days ago

## Pull Requests
- #1605 - feat(desktop): add virtual node config options to Tauri app
- #1604 - feat(ui): add sidebar pin button and verify upgrade banner auto-dismiss
- #1603 - fix(virtual-node): send message history to connecting clients
- #1602 - fix(admin): disable security config save button
- #1596 - Translations update from Hosted Weblate
- #1595 - feat(ui): add purge neighbors button to Messages page
- #1594 - docs(ble-bridge): add Windows native EXE documentation

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.2.3...v3.2.4

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.2.3] - 2026-01-23

## 🔧 Hotfix Release

This hotfix resolves a startup failure on PostgreSQL/MySQL backends introduced in v3.2.1.

### Bug Fixes

- **Fixed PostgreSQL/MySQL startup failure** - Migration 056 (backup_history column fix) now properly supports PostgreSQL and MySQL databases. The migration runs before schema initialization to fix tables with incorrect schemas before index creation is attempted. ([#1586](https://github.com/Yeraze/meshmonitor/pull/1586))

### Technical Details

The previous fix (v3.2.2) only addressed SQLite databases. PostgreSQL/MySQL databases with existing `backup_history` tables that had incorrect schemas would fail at startup with:
```
error: column "timestamp" does not exist
  routine: 'ComputeIndexAttrs'
```

This release adds `runMigration056Postgres()` and `runMigration056Mysql()` functions that:
- Run BEFORE the schema SQL is executed
- Check if the `backup_history` table has the correct columns
- Recreate the table with the correct schema if needed

### Pull Requests

- [#1586](https://github.com/Yeraze/meshmonitor/pull/1586) - fix(migration): add PostgreSQL/MySQL support to migration 056

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.2.2...v3.2.3

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.2.2] - 2026-01-23

## 🔧 Hotfix Release

This hotfix resolves a migration issue that prevented v3.2.1 from starting on some installations.

# NOTE: Do not install if using MySQL or PostGres. There is a breaking bug that will prevent your installation from starting.

### Bug Fixes

- **Fixed migration 056 failing on startup** - The backup_history column migration now handles unexpected table schemas gracefully. Previously, if the table had an unexpected structure (missing `timestamp` column), the migration would fail and prevent the server from starting. ([#1585](https://github.com/Yeraze/meshmonitor/pull/1585))

### Technical Details

Migration 056 now:
- Checks if the table exists before proceeding
- Creates the table with the correct schema if it doesn't exist
- Detects and handles tables with unexpected schemas by recreating them
- Validates required columns exist before attempting data migration
- Logs column names for easier debugging

**Note:** If you had device backup history records in an incompatible schema, they will be lost during migration. The actual backup files on disk remain intact.

### Pull Requests

- [#1585](https://github.com/Yeraze/meshmonitor/pull/1585) - fix(migration): make backup_history migration more robust

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.2.1...v3.2.2

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.2.1] - 2026-01-23

## 🔧 Hotfix Release

This hotfix release addresses database compatibility issues with device backups on PostgreSQL/MySQL backends.

# NOTE: Do not install if using MySQL or PostGres. There is a breaking bug that will prevent your installation from starting.

### Bug Fixes

- **Fixed device backups failing on PostgreSQL/MySQL** - Added missing `backup_history` and `system_backup_history` tables to PostgreSQL and MySQL schemas, and created migration to fix SQLite column names ([#1580](https://github.com/Yeraze/meshmonitor/pull/1580), [#1581](https://github.com/Yeraze/meshmonitor/pull/1581)) - Fixes [#1575](https://github.com/Yeraze/meshmonitor/issues/1575)

### Features

- **Remote Admin improvements** - Successfully completing any remote admin operation now sets the `hasRemoteAdmin` flag for that node. Retrieving device metadata now saves the data to the database, populating the same fields as the Remote Admin Scanner ([#1582](https://github.com/Yeraze/meshmonitor/pull/1582))

### Pull Requests

- [#1580](https://github.com/Yeraze/meshmonitor/pull/1580) - fix(backup): support PostgreSQL/MySQL for device backups
- [#1581](https://github.com/Yeraze/meshmonitor/pull/1581) - fix(backup): add missing backup tables to PostgreSQL/MySQL schemas
- [#1582](https://github.com/Yeraze/meshmonitor/pull/1582) - feat(admin): set hasRemoteAdmin flag on successful remote operations
- [#1583](https://github.com/Yeraze/meshmonitor/pull/1583) - chore: bump version to 3.2.1

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.2.0...v3.2.1

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.2.0] - 2026-01-23

## What's Changed

### ✨ New Features
- **Remote Admin Discovery Scanner** - Scan your mesh network to discover nodes that support remote administration ([#1577](https://github.com/Yeraze/meshmonitor/pull/1577))
- **News Popup Feature** - Add announcements and news notifications for users ([#1571](https://github.com/Yeraze/meshmonitor/pull/1571))
- **Tri-state Channel Permissions** - More granular control over channel-based permissions ([#1569](https://github.com/Yeraze/meshmonitor/pull/1569))
- **Retrieve Device Metadata Button** - Added to Remote Admin page for easier device management ([#1564](https://github.com/Yeraze/meshmonitor/pull/1564))

### 🐛 Bug Fixes
- **PostgreSQL/MySQL Device Backups** - Fixed device backup functionality on PostgreSQL and MySQL backends ([#1580](https://github.com/Yeraze/meshmonitor/pull/1580)) - Closes [#1575](https://github.com/Yeraze/meshmonitor/issues/1575)
- **Security Config Keys** - Preserve public/private keys when updating security configuration ([#1573](https://github.com/Yeraze/meshmonitor/pull/1573))
- **PostgreSQL Position Overrides** - Added PostgreSQL/MySQL support for position override methods ([#1566](https://github.com/Yeraze/meshmonitor/pull/1566))
- **Neighbor Info Display** - Fixed neighbor info display and stale data cleanup in Messages tab ([#1562](https://github.com/Yeraze/meshmonitor/pull/1562))

### 🌐 Translations
- Updated Russian translations ([#1578](https://github.com/Yeraze/meshmonitor/pull/1578), [#1572](https://github.com/Yeraze/meshmonitor/pull/1572))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.1.1...v3.2.0

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.1.1] - 2026-01-21

## What's New in v3.1.1

# Note: My anonymous map is blank.
https://meshmonitor.org/faq.html#the-map-is-blank-for-anonymous-not-logged-in-users

3.1.1 extends the user channel permissions to also cover Node Visibility on the map. This means that if don't have "Read" permissions to a particular channel, you will not be able to see nodes only communicating on that channel.  This is useful for networks with separate sub-networks on non-public channels that you may want to keep hidden from public view (due to precise positioning or other reasons).  A side effect of this is that if you have not granted the Anonymous user read access to any channels, then the map will be blank.

In the upcoming version (3.1.2 or 3.2), there will be additional permissions to allow you to control visibility of a node on the map separate from the Channels Messages interface.


### Features

- **Request Telemetry from Remote Nodes** ([#1558](https://github.com/Yeraze/meshmonitor/pull/1558)) - Closes [#1400](https://github.com/Yeraze/meshmonitor/issues/1400)
  - New "Request Telemetry" button in Messages tab actions menu
  - Select from Device, Environment, Air Quality, or Power metrics
  - Sends empty telemetry packet with `wantResponse:true` to trigger remote node response

- **Extended Environment Telemetry Support** ([#1560](https://github.com/Yeraze/meshmonitor/pull/1560))
  - Added support for all 22 EnvironmentMetrics fields from Meshtastic protobuf
  - New telemetry types: wind (speed, direction, gust, lull), rainfall (1h, 24h), light sensors (lux, UV, IR), soil (moisture, temperature), radiation, distance, weight, IAQ
  - Graph rendering with proper labels and colors for all new metrics

- **Neighbor Info Display in Messages Tab** ([#1556](https://github.com/Yeraze/meshmonitor/pull/1556)) - Closes [#1550](https://github.com/Yeraze/meshmonitor/issues/1550)
  - View neighbor information directly in Messages tab for DM conversations

- **Channel-Based Node Visibility Filtering** ([#1553](https://github.com/Yeraze/meshmonitor/pull/1553))
  - Filter nodes based on channel membership

### Bug Fixes

- **Neighbor Info Lines Respect Position Overrides** ([#1554](https://github.com/Yeraze/meshmonitor/pull/1554)) - Closes [#1552](https://github.com/Yeraze/meshmonitor/issues/1552), [#1526](https://github.com/Yeraze/meshmonitor/issues/1526)
  - Fixed SQLite-specific issue where neighbor info lines ignored position overrides on the map

- **BLE Bridge Healthcheck Fix** ([#1551](https://github.com/Yeraze/meshmonitor/pull/1551))
  - Use Python for BLE bridge healthcheck for better reliability

- **Channel Database Help Link** ([#1548](https://github.com/Yeraze/meshmonitor/pull/1548))
  - Updated help link to point to MeshMonitor documentation

### Other Changes

- Translations update from Hosted Weblate ([#1549](https://github.com/Yeraze/meshmonitor/pull/1549))

---

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.1.0...v3.1.1

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.1.0] - 2026-01-21

## What's New in 3.1.0

### New Features

#### Channel Database for Server-Side Packet Decryption
Store unlimited channel configurations beyond your device's 8 slots and decrypt packets server-side. This allows monitoring encrypted traffic from channels you're not actively participating in.

- Store channel name and PSK combinations in MeshMonitor's database
- Automatic server-side decryption of incoming encrypted packets
- Retroactive processing of historical encrypted packets when adding new channels
- Read-only access (view decrypted content without transmit capability)
- Permission-based access control for non-admin users

See the [Channel Database documentation](https://yeraze.github.io/meshmonitor/features/channel-database) for details.

#### Enhanced Traceroute Visualization
- Focused view mode for traceroute paths
- Distinct path colors for better visualization

#### Python Requests Library
User scripts can now use `import requests` for HTTP calls without manual installation.

### Bug Fixes

- **PostgreSQL/MySQL schema fixes** - Fixed upgrade_history table schema mismatch and boolean type handling for auto_traceroute_log
- **Direct neighbors API** - Fixed hardcoded URL that caused 404 errors when BASE_URL differs from default
- **Bind mount conflicts** - Internal scripts now deploy to `/data/.meshmonitor-internal/` to avoid conflicts with user script directories during upgrades

### Changes Since v3.0.3

- [#1547](https://github.com/Yeraze/meshmonitor/pull/1547) - feat: add Python requests library to Docker image
- [#1544](https://github.com/Yeraze/meshmonitor/pull/1544) - fix: move internal scripts to separate directory to avoid bind mount conflicts
- [#1543](https://github.com/Yeraze/meshmonitor/pull/1543) - fix: use ApiService for direct-neighbors endpoint instead of hardcoded URL
- [#1542](https://github.com/Yeraze/meshmonitor/pull/1542) - fix: PostgreSQL/MySQL schema bugs for upgrade_history and traceroute
- [#1541](https://github.com/Yeraze/meshmonitor/pull/1541) - Translations update from Hosted Weblate
- [#1540](https://github.com/Yeraze/meshmonitor/pull/1540) - feat: add Channel Database for server-side packet decryption
- [#1536](https://github.com/Yeraze/meshmonitor/pull/1536) - feat: enhance traceroute visualization with focused view and distinct path colors

### Issues Resolved

- [#1545](https://github.com/Yeraze/meshmonitor/issues/1545) - Add py3-requests to Docker image
- [#1539](https://github.com/Yeraze/meshmonitor/issues/1539) - PostgreSQL upgrade_history column does not exist
- [#1538](https://github.com/Yeraze/meshmonitor/issues/1538) - Request Neighbor Info button not working
- [#1537](https://github.com/Yeraze/meshmonitor/issues/1537) - PostgreSQL auto_traceroute_log boolean type error
- [#1518](https://github.com/Yeraze/meshmonitor/issues/1518) - Scripts disappearing during upgrade with bind mounts
- [#1495](https://github.com/Yeraze/meshmonitor/issues/1495) - Channel Database feature request

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.0.3...v3.1.0

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.0.3] - 2026-01-20

## What's Changed

This patch release includes several bug fixes for multi-database deployments (PostgreSQL/MySQL) and improves the reliability of device configuration handling.

### Bug Fixes

- **fix: map overlays now respect position overrides** - Traceroute paths and node markers now correctly use overridden positions on the map ([#1527](https://github.com/Yeraze/meshmonitor/pull/1527)) - Fixes [#1526](https://github.com/Yeraze/meshmonitor/issues/1526)
- **fix: upgrade service now works with PostgreSQL and MySQL** - Self-upgrade functionality no longer fails with "SQLite method 'prepare' called" error on non-SQLite databases ([#1528](https://github.com/Yeraze/meshmonitor/pull/1528))
- **fix: favorite telemetry retention now works on PostgreSQL/MySQL** - Favorited telemetry is now properly retained for the configured period instead of being deleted with regular telemetry ([#1529](https://github.com/Yeraze/meshmonitor/pull/1529))
- **fix: relay node matching now filters to plausible candidates only** - Relay suggestions now only show direct neighbors or 1-hop nodes instead of distant nodes with matching bytes ([#1531](https://github.com/Yeraze/meshmonitor/pull/1531))
- **fix: add missing notification preference columns for PostgreSQL/MySQL** - Resolves "column enabledChannels does not exist" error on PostgreSQL deployments ([#1532](https://github.com/Yeraze/meshmonitor/pull/1532))
- **fix: redirect unauthorized users from protected tabs** - Users can no longer access protected tabs (settings, automation, configuration) via direct URL navigation without proper permissions ([#1534](https://github.com/Yeraze/meshmonitor/pull/1534))
- **fix: clear stale device config after disconnect/reconnect** - Device configuration is now properly cleared on disconnect, preventing stale LoRa config data after device reboot ([#1535](https://github.com/Yeraze/meshmonitor/pull/1535))

### Performance Improvements

- **refactor: optimize DELETE queries to use direct WHERE clauses** - Replaced inefficient SELECT-then-DELETE-in-loop patterns with direct DELETE WHERE statements, reducing database round trips from thousands to 1-2 per operation ([#1530](https://github.com/Yeraze/meshmonitor/pull/1530))

---

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.0.2...v3.0.3

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.0.2] - 2026-01-20

## What's Changed

### Bug Fixes
- **fix(desktop): add JIT entitlements for macOS Node.js binary** - Fixes crash on macOS ARM64 with "Failed to reserve virtual memory for CodeRange" error ([#1524](https://github.com/Yeraze/meshmonitor/pull/1524)) - Fixes [#1478](https://github.com/Yeraze/meshmonitor/issues/1478)
- **fix: notification channel settings not persisting** - Channel selections, monitored nodes, whitelist, and blacklist now properly save and load ([#1523](https://github.com/Yeraze/meshmonitor/pull/1523)) - Fixes [#1519](https://github.com/Yeraze/meshmonitor/issues/1519)
- **fix(api): enforce user permissions on v1 API read endpoints** ([#1517](https://github.com/Yeraze/meshmonitor/pull/1517))

### Documentation
- Update Discord invite link ([#1522](https://github.com/Yeraze/meshmonitor/pull/1522))
- Update bug_report.md with database options ([#1520](https://github.com/Yeraze/meshmonitor/pull/1520))

### Translations
- Translations update from Hosted Weblate ([#1514](https://github.com/Yeraze/meshmonitor/pull/1514))

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v3.0.1...v3.0.2

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.0.1] - 2026-01-19

# Release Notes - v3.0.1 Hotfix

## Overview

MeshMonitor 3.0.1 is a hotfix release addressing several bugs reported after the v3.0.0 "MultiDatabase" release.

---

## Bug Fixes

### Desktop Application
- [#1509](https://github.com/Yeraze/meshmonitor/pull/1509) - **Fix Windows desktop app startup crash** - Include missing `db` directory in Tauri bundle, fixing "Cannot find module 'dist/db/drivers/sqlite.js'" error (Fixes [#1508](https://github.com/Yeraze/meshmonitor/issues/1508))

### User Interface
- [#1507](https://github.com/Yeraze/meshmonitor/pull/1507) - **Fix Audit Logs "Invalid Date" display** - Correctly handle timestamp format in audit log entries (Fixes [#1505](https://github.com/Yeraze/meshmonitor/issues/1505))
- [#1507](https://github.com/Yeraze/meshmonitor/pull/1507) - **Hide Database Maintenance section for PostgreSQL/MySQL** - The maintenance feature is SQLite-specific; now correctly hidden for other database backends
- [#1507](https://github.com/Yeraze/meshmonitor/pull/1507) - **Fix SQLite notification preferences save error** - Correct Drizzle schema column names to match actual SQLite table structure
- [#1512](https://github.com/Yeraze/meshmonitor/pull/1512) - **Fix accuracy circles showing for hidden nodes** - Apply same filters (hide incomplete nodes, hide MQTT nodes) to accuracy and uncertainty circles (Fixes [#1411](https://github.com/Yeraze/meshmonitor/issues/1411))

### Enhancements
- [#1511](https://github.com/Yeraze/meshmonitor/pull/1511) - **Increase font size for hop count and message time** - Improved readability in Channels panel (Fixes [#1433](https://github.com/Yeraze/meshmonitor/issues/1433))

---

## Upgrade Instructions

### Docker
```bash
docker pull ghcr.io/yeraze/meshmonitor:3.0.1
docker compose down && docker compose up -d
```

### Helm
```bash
helm repo update
helm upgrade meshmonitor meshmonitor/meshmonitor --version 3.0.1
```

### Desktop
Download the latest installer from the [Releases page](https://github.com/Yeraze/meshmonitor/releases/tag/v3.0.1).

---

## Previous Release

For the full v3.0.0 "MultiDatabase" release notes including multi-database support, see the [v3.0.0 Release](https://github.com/Yeraze/meshmonitor/releases/tag/v3.0.0).

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [3.0.0] - 2026-01-19

# MeshMonitor v3.0.0 "MultiDatabase"

MeshMonitor 3.0.0 is a major release introducing **multi-database support**, allowing you to choose between SQLite (default), PostgreSQL, or MySQL/MariaDB as your database backend.

## 📚 Documentation

- **[Database Migration Guide](https://meshmonitor.org/database-migration)** - How to migrate from SQLite to PostgreSQL/MySQL
- **[Database Configuration](https://meshmonitor.org/development/database)** - Detailed setup instructions for all database backends
- **[Full Documentation](https://meshmonitor.org/)** - Complete MeshMonitor documentation

---

## ✨ Highlights

- **PostgreSQL and MySQL/MariaDB Support** - Enterprise-ready database options with full feature parity
- **Database Migration Tool** - Seamlessly migrate your existing SQLite database to PostgreSQL or MySQL
- **Customizable Tapback Reactions** - Configure your own set of emoji reactions
- **Script Metadata Support** - Enhanced UI display for user scripts with descriptions and icons
- **Auto-Traceroute for All Databases** - PostgreSQL and MySQL now support automatic traceroute functionality
- **PKI Key Management** - Automatic detection and repair of PKI key mismatches

---

## ⚠️ Breaking Changes

### Database Architecture
- All database methods are now async to support multiple database backends
- If you have custom integrations using the database API, update to use the new async methods

### Node.js Requirements
- Node 18 is no longer officially supported
- Minimum recommended version: Node 20.x
- Officially tested on: Node 20.x and 22.x

---

## 🚀 Major Features

### Multi-Database Support
- [#1460](https://github.com/Yeraze/meshmonitor/pull/1460) - PostgreSQL and MySQL Database Support
- [#1404](https://github.com/Yeraze/meshmonitor/pull/1404) - PostgreSQL support as optional database backend
- [#1405](https://github.com/Yeraze/meshmonitor/pull/1405) - MySQL/MariaDB support as database backend

Configure via `DATABASE_URL` environment variable:
```bash
# PostgreSQL
DATABASE_URL=postgres://user:password@host:5432/meshmonitor

# MySQL/MariaDB
DATABASE_URL=mysql://user:password@host:3306/meshmonitor

# SQLite (default - no configuration needed)
```

### Database Migration & Compatibility
- [#1489](https://github.com/Yeraze/meshmonitor/pull/1489) - PostgreSQL/MySQL support for auto-traceroute
- [#1485](https://github.com/Yeraze/meshmonitor/pull/1485) - PostgreSQL column type migration fixes
- [#1473](https://github.com/Yeraze/meshmonitor/pull/1473) - PostgreSQL/MySQL support for API token management
- [#1440](https://github.com/Yeraze/meshmonitor/pull/1440) - PostgreSQL/MySQL support for sync database methods
- [#1438](https://github.com/Yeraze/meshmonitor/pull/1438) - Async methods for traceroute log and audit
- [#1436](https://github.com/Yeraze/meshmonitor/pull/1436) - Updated tests for async database methods
- [#1412](https://github.com/Yeraze/meshmonitor/pull/1412) - PostgreSQL/MySQL cache sync for node modifications

### New Features
- [#1482](https://github.com/Yeraze/meshmonitor/pull/1482) - Customizable tapback emoji reactions
- [#1492](https://github.com/Yeraze/meshmonitor/pull/1492) - Script metadata support for enhanced UI display
- [#1435](https://github.com/Yeraze/meshmonitor/pull/1435) - Show channel ID for encrypted packets
- [#1439](https://github.com/Yeraze/meshmonitor/pull/1439) - Show session passkey status for remote nodes
- [#1444](https://github.com/Yeraze/meshmonitor/pull/1444) - Add uptimeSeconds to v1 nodes API
- [#1403](https://github.com/Yeraze/meshmonitor/pull/1403) - Battery status monitor auto-responder script
- [#1396](https://github.com/Yeraze/meshmonitor/pull/1396) - Security configuration section on Device page
- [#1394](https://github.com/Yeraze/meshmonitor/pull/1394) - Request neighbor info from remote nodes
- [#1389](https://github.com/Yeraze/meshmonitor/pull/1389) - Node Hops Calculation setting
- [#1387](https://github.com/Yeraze/meshmonitor/pull/1387) - Node opacity dimming based on last heard time
- [#1379](https://github.com/Yeraze/meshmonitor/pull/1379) - Display last traceroute in node popup on map
- [#1377](https://github.com/Yeraze/meshmonitor/pull/1377) - GPS accuracy circles on map
- [#1376](https://github.com/Yeraze/meshmonitor/pull/1376) - Filter CLIENT_MUTE from relay modal
- [#1367](https://github.com/Yeraze/meshmonitor/pull/1367) - GPS satellites in view as telemetry graph
- [#1357](https://github.com/Yeraze/meshmonitor/pull/1357) - PUID/PGID environment variable support for Docker
- [#1352](https://github.com/Yeraze/meshmonitor/pull/1352) - Navigate to channel/DM from push notifications
- [#1349](https://github.com/Yeraze/meshmonitor/pull/1349) - Auto key management for PKI key mismatch repair
- [#1348](https://github.com/Yeraze/meshmonitor/pull/1348) - Detect and display PKI key mismatch errors
- [#1329](https://github.com/Yeraze/meshmonitor/pull/1329) - Log outgoing mesh commands to Packet Monitor
- [#1325](https://github.com/Yeraze/meshmonitor/pull/1325) - Automated database maintenance feature
- [#1398](https://github.com/Yeraze/meshmonitor/pull/1398) - Display MQTT indicator for unknown SNR in traceroutes

---

## 🐛 Bug Fixes

### Database & Backend
- [#1491](https://github.com/Yeraze/meshmonitor/pull/1491) - Prevent PKI key corruption from addContact messages
- [#1483](https://github.com/Yeraze/meshmonitor/pull/1483) - Wait for database initialization before accepting requests
- [#1479](https://github.com/Yeraze/meshmonitor/pull/1479) - Fix DM routing, SQLite schema, and purge validation
- [#1477](https://github.com/Yeraze/meshmonitor/pull/1477) - Add logging for mark-as-read operations
- [#1476](https://github.com/Yeraze/meshmonitor/pull/1476) - Convert booleans to integers for SQLite binding
- [#1461](https://github.com/Yeraze/meshmonitor/pull/1461) - Address type safety issues from v3.0 PR review
- [#1445](https://github.com/Yeraze/meshmonitor/pull/1445) - Don't send config while radio is restarting
- [#1441](https://github.com/Yeraze/meshmonitor/pull/1441) - Include reset-admin.mjs script in Docker image
- [#1395](https://github.com/Yeraze/meshmonitor/pull/1395) - Improve Remote Admin config load reliability
- [#1393](https://github.com/Yeraze/meshmonitor/pull/1393) - Add detection and logging for virtual node ID mismatches
- [#1385](https://github.com/Yeraze/meshmonitor/pull/1385) - Correct RX/TX direction for packets from local node
- [#1381](https://github.com/Yeraze/meshmonitor/pull/1381) - Use precision_bits for accuracy circles
- [#1359](https://github.com/Yeraze/meshmonitor/pull/1359) - Filter out internal ADMIN_APP and ROUTING_APP packets
- [#1353](https://github.com/Yeraze/meshmonitor/pull/1353) - Auto Responder replies now work on channels
- [#1347](https://github.com/Yeraze/meshmonitor/pull/1347) - Cache telemetry types to reduce poll latency
- [#1346](https://github.com/Yeraze/meshmonitor/pull/1346) - Use WebSocket message data directly
- [#1343](https://github.com/Yeraze/meshmonitor/pull/1343) - Delete broadcast messages when purging node
- [#1334](https://github.com/Yeraze/meshmonitor/pull/1334) - Consistent nullish coalescing for txEnabled
- [#1333](https://github.com/Yeraze/meshmonitor/pull/1333) - Add missing txEnabled fields to Remote Admin LoRa config

### Frontend & UI
- [#1494](https://github.com/Yeraze/meshmonitor/pull/1494) - Clarify device-reported node counts in graph labels
- [#1486](https://github.com/Yeraze/meshmonitor/pull/1486) - Show most recent message timestamp in Recent Activity
- [#1480](https://github.com/Yeraze/meshmonitor/pull/1480) - Fix orphaned security issue details display
- [#1451](https://github.com/Yeraze/meshmonitor/pull/1451) - Remove duplicate tray icon on Windows
- [#1448](https://github.com/Yeraze/meshmonitor/pull/1448) - Set default height for messages container
- [#1417](https://github.com/Yeraze/meshmonitor/pull/1417) - Improve push notification scroll to message
- [#1419](https://github.com/Yeraze/meshmonitor/pull/1419) - Handle empty/corrupted desktop config files

### Networking & CORS
- [#1466](https://github.com/Yeraze/meshmonitor/pull/1466) - Correct IP address byte order for static WiFi config
- [#1465](https://github.com/Yeraze/meshmonitor/pull/1465) - Allow X-CSRF-Token header in CORS configuration

### Internationalization
- [#1467](https://github.com/Yeraze/meshmonitor/pull/1467) - Update purge warning to include local database
- [#1450](https://github.com/Yeraze/meshmonitor/pull/1450) - Add missing channel edit translations
- [#1421](https://github.com/Yeraze/meshmonitor/pull/1421) - Add missing channel config translations
- [#1402](https://github.com/Yeraze/meshmonitor/pull/1402) - Correct incomplete githubPath URLs in scripts gallery

---

## 📖 Documentation

- [#1481](https://github.com/Yeraze/meshmonitor/pull/1481) - Add WX Weather Alerts and Carrier Outage scripts to gallery
- [#1418](https://github.com/Yeraze/meshmonitor/pull/1418) - Add Indiana Mesh to site gallery
- [#1392](https://github.com/Yeraze/meshmonitor/pull/1392) - Add Radio Identity + QTH script to gallery
- [#1363](https://github.com/Yeraze/meshmonitor/pull/1363) - Fix MESHTASTIC_STALE_CONNECTION_TIMEOUT default value
- [#1361](https://github.com/Yeraze/meshmonitor/pull/1361) - Update documentation for protocol constants
- [#1320](https://github.com/Yeraze/meshmonitor/pull/1320) - Fix meshtasticd documentation with correct CLI options

---

## 🌐 Translations

Thanks to our translation community on Hosted Weblate:
- [#1468](https://github.com/Yeraze/meshmonitor/pull/1468), [#1446](https://github.com/Yeraze/meshmonitor/pull/1446), [#1422](https://github.com/Yeraze/meshmonitor/pull/1422), [#1407](https://github.com/Yeraze/meshmonitor/pull/1407)
- [#1388](https://github.com/Yeraze/meshmonitor/pull/1388), [#1380](https://github.com/Yeraze/meshmonitor/pull/1380), [#1369](https://github.com/Yeraze/meshmonitor/pull/1369), [#1365](https://github.com/Yeraze/meshmonitor/pull/1365)
- [#1345](https://github.com/Yeraze/meshmonitor/pull/1345), [#1342](https://github.com/Yeraze/meshmonitor/pull/1342), [#1332](https://github.com/Yeraze/meshmonitor/pull/1332), [#1327](https://github.com/Yeraze/meshmonitor/pull/1327)
- [#1319](https://github.com/Yeraze/meshmonitor/pull/1319)

---

## 🔧 Infrastructure

- [#1360](https://github.com/Yeraze/meshmonitor/pull/1360) - Extract Meshtastic protocol constants to shared file
- [#1457](https://github.com/Yeraze/meshmonitor/pull/1457) - Use npm install instead of npm ci in CI
- [#1456](https://github.com/Yeraze/meshmonitor/pull/1456) - Add --legacy-peer-deps to npm ci commands

---

## 📦 Migration Guide

### Upgrading from v2.x

1. **Backup your database** before upgrading
2. The existing SQLite database will continue to work without changes
3. To migrate to PostgreSQL or MySQL, use the migration tool:
   ```bash
   # Set up target database
   export DATABASE_URL=postgres://user:password@host:5432/meshmonitor

   # Run migration
   npm run migrate-db -- --from sqlite:/data/meshmonitor.db --to $DATABASE_URL
   ```

See the [Database Migration Guide](https://meshmonitor.app/database-migration) for detailed instructions.

---

## 🙏 Contributors

Thanks to all contributors who made this release possible, including:
- The MeshMonitor core team
- Translation contributors via Hosted Weblate
- Community bug reporters and testers

---

**Full Changelog**: https://github.com/Yeraze/meshmonitor/compare/v2.22.0...v3.0.0

---

## Proxmox LXC Template

This release includes a Proxmox-compatible LXC container template for MeshMonitor.

### Installation

1. Download the `.tar.gz` template file
2. Verify the SHA256 checksum (optional but recommended)
3. Upload to your Proxmox server: `scp meshmonitor-*.tar.gz root@proxmox:/var/lib/vz/template/cache/`
4. Create a new LXC container from the template via Proxmox web UI
5. Configure `/etc/meshmonitor/meshmonitor.env` with your Meshtastic node IP
6. Start the container and access the web UI on port 8080

### Documentation

See the [Proxmox LXC Deployment Guide](https://github.com/jeremiah-k/meshmonitor/blob/main/docs/deployment/PROXMOX_LXC_GUIDE.md) for detailed instructions.

### Limitations

- Auto-upgrade feature is not supported in LXC deployments
- Manual updates required (download new template for each version)
- Community-supported (Docker remains the primary deployment method)


## [2.18.1] - 2025-11-15

### Added
- **Clickable URL Rendering in Messages** ([#614](https://github.com/Yeraze/meshmonitor/pull/614)): Automatic URL detection with rich link previews
  - **Automatic URL Detection**: Detects HTTP/HTTPS URLs in all message text using regex pattern
  - **Clickable Links**: URLs converted to clickable links that open in new tabs with security (`rel="noopener noreferrer"`)
  - **Rich Link Previews**: Display preview cards with metadata (title, description, image, site name)
    - Fetches Open Graph, Twitter Card, and standard meta tags from target URLs
    - Beautiful card-based layout with responsive design (max-width 400px)
    - Displays website favicons, titles, descriptions, and preview images
    - Styled with Catppuccin theme variables for consistency
  - **Lazy Loading with Intersection Observer**: Performance-optimized preview fetching
    - Only fetches previews for messages in or near the viewport (100px margin)
    - Prevents excessive API calls on initial page load
    - One-time fetch per message with URL
    - Smooth UX with loading states and animations
  - **Backend Link Preview Endpoint**: New `/api/link-preview` endpoint
    - Fetches and parses HTML metadata from URLs
    - 5-second timeout to prevent hanging requests
    - Protocol validation (only HTTP/HTTPS allowed)
    - HTML entity decoding for safe text display
    - Resolves relative URLs to absolute
  - **BASE_URL Support**: Properly respects BASE_URL configuration via ApiService
  - **Security Features**:
    - Links open in new tabs with security attributes
    - URL protocol validation
    - Request timeouts
    - Safe HTML entity handling
  - **Works in All Message Types**: Channel messages, direct messages, and traceroute messages


## [2.12.2] - 2025-10-31

### Added
- **Auto Welcome Functionality** ([#412](https://github.com/Yeraze/meshmonitor/pull/412)): Automatically send personalized welcome messages to new nodes joining the mesh network
  - **Dynamic Token System**: 7 customizable tokens for personalized messages
    - `{LONG_NAME}`, `{SHORT_NAME}` - Node identification
    - `{VERSION}` - MeshMonitor version
    - `{DURATION}` - Time since node first seen
    - `{FEATURES}` - Enabled automation features with emojis
    - `{NODECOUNT}`, `{DIRECTCOUNT}` - Network statistics
  - **Smart Welcome Logic**: 24-hour cooldown to prevent spam
  - **Wait for Name Feature**: Skip nodes with default names until personalized
  - **Routing Options**: Send as DM or to specific channel
  - **Database Migration**: Automatic migration prevents "thundering herd" of welcome messages on first boot
  - **Comprehensive Testing**: 27 new tests covering integration and migration scenarios

- **Auto Announce Scheduled Sends** ([#413](https://github.com/Yeraze/meshmonitor/pull/413)): Precise time-based scheduling using cron expressions as alternative to fixed intervals
  - **Cron Expression Scheduling**: Schedule announcements at specific times (e.g., daily at 9 AM)
  - **Live Validation**: Real-time validation with visual feedback (green checkmark/red error)
  - **Integrated Help**: Direct link to [crontab.guru](https://crontab.guru/) for cron expression assistance
  - **Smart UI**: Conditional display of interval OR cron input based on selected mode
  - **Immediate Apply**: Schedule changes restart scheduler instantly - no container restart needed
  - **Default Expression**: `0 */6 * * *` (every 6 hours at top of hour)
  - **Dual-Mode Scheduler**: Supports both interval-based and cron-based execution
  - **New Dependencies**: `node-cron` for backend scheduling, `cron-validator` for frontend validation

- **Security Monitoring Page** ([#414](https://github.com/Yeraze/meshmonitor/pull/414)): Comprehensive mesh network security monitoring
  - **New Security Tab**: Dedicated interface for monitoring encryption key security
  - **Low-Entropy Key Detection**: Identifies nodes using weak encryption keys vulnerable to brute-force attacks
    - Displays key entropy scores with severity indicators (High Risk, Medium Risk, Low Risk)
    - Shows hardware model information for affected nodes
    - Direct links to detailed remediation documentation
  - **Duplicate Key Detection**: Identifies nodes sharing the same encryption key
    - Groups nodes by duplicate encryption keys
    - Highlights privacy violations between devices
    - Shows impacted node count per duplicate key
    - Links to comprehensive fix instructions
  - **Security Permission**: New granular permission for accessing security monitoring
    - Read permission for viewing security scan results
    - Write permission for initiating security scans
    - Integrated into user management UI with proper Read/Write checkboxes
  - **Comprehensive Documentation**: User-facing guides for fixing security issues
    - `docs/security-low-entropy-keys.md` (257 lines) - Complete guide to fixing weak keys
    - `docs/security-duplicate-keys.md` (355 lines) - Complete guide to resolving duplicate keys
    - Platform-specific instructions for iOS, Android, and CLI
    - Real-world security scenarios and attack explanations
    - Step-by-step remediation instructions
    - FAQ sections addressing common concerns

### Fixed
- **Permission UI**: Fixed Security permission displaying incorrect text in Users panel
  - Changed from "Can initiate traceroutes" to proper Read/Write checkboxes
  - Security permission now displays consistently with other resources

### Changed
- **User Management**: Enhanced permission model to include security resource
  - Added 'security' to default admin permissions
  - Security resource excluded from default user permissions
- **Auto Announce Architecture**: Enhanced scheduler to support both interval and cron-based execution modes


## [2.11.3] - 2025-10-28

### Added
- **Enhanced Node Details Block** (#366, #384): Added comprehensive node information display on Messages page
  - New "Node Details" block displays between message conversation and telemetry graphs
  - **Node ID display in hex and decimal formats** (e.g., 0x43588558 and 1129874776)
  - Shows battery level with voltage (color-coded: green >75%, yellow 25-75%, red <25%)
  - Displays signal quality metrics (SNR and RSSI with quality indicators)
  - Shows network utilization (channel utilization and air utilization TX)
  - Displays device information (hardware model with image, role, firmware version)
  - Hardware images fetched from Meshtastic web-flasher repository (70+ device images)
  - Friendly hardware names (e.g., "STATION G2" instead of "STATION_G2")
  - Shows network position (hops away, MQTT connection status)
  - Displays last heard timestamp with relative time formatting
  - Responsive grid layout (2 columns on desktop, 1 column on mobile)
  - Graceful handling of missing metrics (shows "N/A" for unavailable data)
  - Color-coded indicators for battery, signal quality, and utilization levels
  - Comprehensive hardware model decoder (116 device types from Meshtastic protobufs)
  - Device role decoder (Client, Router, Tracker, Sensor, etc.)

- **Device Configuration Backup Improvements** (#381): Enhanced backup functionality and user experience
  - Improved backup filename format with timestamp (NodeID-YYYY-MM-DD-HH-MM-SS.yaml)
  - Enhanced backup modal UI with clearer instructions
  - Better error handling and user feedback

### Fixed
- **Map Popup Visibility** (#383, #386): Improved popup centering when clicking node markers
  - Dynamic viewport-relative offset (1/4 of map height) adapts to different screen sizes
  - Single smooth animation instead of competing pan operations
  - Popup consistently centers in viewport without being cut off
  - Eliminated "fighting" animations between map controller and popup opening

- **Connection Status Detection** (#378, #387): Added timeout to detect backend unavailability
  - 10-second timeout on fetch requests prevents indefinite hanging
  - Connection status updates to "Disconnected" within 10-15 seconds when backend unavailable
  - Improved browser compatibility with DOMException and Error handling
  - Memory leak prevention with proper timeout cleanup in finally block

- **Apprise URL Validation** (#385): Loosened URL validation to support special characters
  - Improved compatibility with Apprise notification services
  - Supports special characters in Apprise URLs
  - Better error messages for invalid URLs


## [2.10.4] - 2025-10-25

### Added
- **Traceroute History**: View complete traceroute history for any node pair
  - New "View History" button in Messages tab for nodes with traceroute data
  - Displays all traceroute attempts including successful and failed attempts
  - Shows both forward and return routes with SNR values
  - Includes calculated total distance for each route
  - Tracks auto-traceroute and manual user-initiated traceroutes
  - Persistent storage with configurable history limit (50 records per node pair)

### Fixed
- Improved database performance with dedicated index for traceroute queries
- Fixed potential race condition in traceroute recording with database transactions
- Enhanced API input validation for better security

### Changed
- Replaced magic numbers with configuration constants for improved maintainability
- Optimized traceroute display performance with memoized route formatting


## [2.10.3] - 2025-10-25

### Added
- **Telemetry Dashboard Enhancements**: Enhanced telemetry dashboard with advanced data management
  - Filter telemetry by node name or ID with instant search
  - Sort nodes by name, ID, battery level, voltage, or last update time
  - Drag-and-drop to reorder telemetry cards for personalized layout
  - Persistent card order saved to local storage
  - Clear visual indicators for search and sort states

### Fixed
- **Session Management**: Added SESSION_ROLLING option for improved user experience
  - When enabled, active users stay logged in indefinitely by resetting session expiry on each request
  - Defaults to `true` for better UX - users won't be logged out while actively using the app
  - Configurable via `SESSION_ROLLING` environment variable
  - Works in conjunction with `SESSION_MAX_AGE` for flexible session control

### Changed
- Enhanced telemetry card layout with better visual hierarchy
- Improved UX for managing large numbers of nodes
- Updated README with SESSION_ROLLING documentation


## [2.4.6] - 2025-01-13

### Fixed
- **OIDC Callback Parameter Preservation**: Fixed OIDC authentication failure with RFC 9207-compliant providers (PocketID, etc.) that include the `iss` (issuer) parameter in authorization callbacks
  - Modified callback handler to preserve all query parameters from authorization callback instead of reconstructing URL with only code/state
  - Now passes complete callback URL to openid-client's authorizationCodeGrant function
  - Maintains full backward compatibility with existing OIDC providers (Authentik, Keycloak, Auth0, Okta, Azure AD)
  - Resolves "response parameter iss (issuer) missing" error
  - Fixes #197


## [2.1.0] - 2025-10-10

### Added
- **Connection Control**: Manual disconnect/reconnect from Meshtastic node with permission control
  - Disconnect button in header to manually stop connection to node
  - Reconnect button appears when user has manually disconnected
  - New `connection` permission resource to control access to disconnect/reconnect functionality
  - Cached data remains accessible while disconnected (read-only mode)
  - Prevents automatic reconnection when user has manually disconnected
  - Connection state preserved through page refreshes

- **Traceroute Permission**: Fine-grained control over traceroute initiation
  - New `traceroute` permission resource to control who can initiate traceroute requests
  - Separate permission from viewing traceroute results (which uses `info:read`)
  - Traceroute button in Messages tab now requires `traceroute:write` permission
  - Default permissions: admins can initiate, regular users can view only

- **Permission UI Enhancements**:
  - Single-checkbox UI for binary permissions (connection, traceroute)
  - Intuitive "Can Control Connection" and "Can Initiate Traceroutes" labels
  - Simplified permission management for action-based resources

- **Header Improvements**:
  - Display connected node name in header: "LongName (ShortName) - !ID"
  - IP address shown in tooltip on hover
  - Better visibility of which node you're connected to

### Changed
- Traceroute endpoint now requires `traceroute:write` permission instead of `info:write`
- Connection status now includes `user-disconnected` state
- Frontend polling respects user-disconnected state
- Route segments and neighbor info remain accessible when disconnected

### Technical Improvements
- Database migrations 003 and 004 for new permission resources
- User disconnected state management in MeshtasticManager
- Comprehensive test coverage for new connection control endpoints
- Permission model tests updated for connection and traceroute resources
- All test suites (515 tests) passing successfully

### Fixed
- Data display when manually disconnected from node
- Route segments functionality while disconnected
- Page refresh behavior when in disconnected state


## [2.0.1] - 2025-10-09

### Fixed
- Cookie security configuration with `COOKIE_SECURE` and `COOKIE_SAMESITE` environment variables


## [2.0.0] - 2025-10-08

### Added
- Authentication and user management system
- Role-based access control with granular permissions
- Update notification system with GitHub release checking


## [1.15.0] - 2025-10-06

### Added
- **Two-Way Favorites Sync**: Synchronize favorite nodes to Meshtastic device
  - Send `set_favorite_node` and `remove_favorite_node` admin messages to device
  - Session passkey management with automatic refresh (300 second expiry)
  - Graceful degradation: database updates succeed even if device sync fails
  - Device sync status reporting in API responses
  - Frontend displays sync success/failure status in console

### Changed
- **Favorites API Enhancement**: `/api/nodes/:nodeId/favorite` endpoint now supports device sync
  - Added `syncToDevice` parameter (default: true) to toggle device synchronization
  - Response includes `deviceSync` object with status ('success', 'failed', 'skipped') and optional error message
  - Database update and device sync are independent operations

### Technical Improvements
- Admin message creation methods in protobufService:
  - `createGetOwnerRequest()` - Request session passkey from device
  - `createSetFavoriteNodeMessage()` - Send favorite node to device
  - `createRemoveFavoriteNodeMessage()` - Remove favorite from device
  - `decodeAdminMessage()` - Parse admin message responses
  - `createAdminPacket()` - Wrap admin messages in ToRadio packets
- Session passkey lifecycle management in meshtasticManager
- Admin message processing for extracting session passkey from responses
- Automatic passkey refresh with 290-second buffer before expiry


## [1.4.0] - 2025-09-29

### Added
- **Telemetry Favorites Dashboard**: Pin your favorite telemetry metrics for quick access
  - Star/unstar nodes to mark as favorites
  - Dedicated favorites dashboard showing only starred nodes
  - Persistent favorites storage in database
  - Quick toggle between all nodes and favorites view

### Changed
- **Major Dependency Updates**:
  - Upgraded to React 19 with improved performance and features
  - Upgraded to react-leaflet v5 for better map functionality
  - Upgraded to Express 5 for enhanced server capabilities
  - Upgraded to Node.js 22 (deprecated Node 18 support)
  - Upgraded to ESLint 9 and TypeScript ESLint 8
  - Upgraded to Vite 6 for faster builds

### Fixed
- Express 5 wildcard route compatibility issue preventing server startup
- Docker build issues with missing @meshtastic/protobufs dependency
- Server test failures after jsdom v27 upgrade
- Various dependency vulnerabilities through updates

### Technical Improvements
- Modernized entire dependency stack for better security and performance
- Improved build times with updated tooling
- Enhanced type safety with latest TypeScript ESLint
- Better development experience with latest Vite and React


## [1.1.0] - 2025-09-28

### Added
- **GitHub Container Registry Publishing**: Pre-built Docker images now available
  - Automated Docker image building and publishing to `ghcr.io/yeraze/meshmonitor`
  - GitHub Actions workflow for continuous image publishing
  - Multi-tag strategy: `latest`, version tags (`1.1.0`, `1.1`, `1`), and branch names
  - Docker buildx with layer caching for optimal build performance
  - No local build step required for deployment

- **Enhanced Deployment Options**:
  - Pre-built images available at GitHub Container Registry
  - Updated docker-compose.yml to use GHCR images by default
  - Documented local build option for developers
  - Version pinning support for production stability

- **Improved Documentation**:
  - Docker image version and size badges in README
  - Comprehensive deployment instructions for both pre-built and local builds
  - Available image tags documentation
  - Quick start guide updated with GHCR instructions

### Changed
- docker-compose.yml now uses `ghcr.io/yeraze/meshmonitor:latest` by default
- Enhanced .dockerignore for optimized build context
- Updated Docker support feature list

### Technical Improvements
- GitHub Actions workflow with PR build validation
- Automated multi-architecture image builds
- Layer caching for faster subsequent builds
- Public GHCR package for easy access


## [1.0.0] - 2025-09-28

This is the initial stable release of MeshMonitor, a comprehensive web application for monitoring Meshtastic mesh networks over IP.

### Features Included in 1.0.0

### Added
- **Automatic Traceroute Scheduler**: Intelligent network topology discovery
  - Runs every 3 minutes to discover mesh network routes
  - Selects nodes needing traceroutes (no data or oldest traceroute)
  - Stores complete route paths with SNR data for each hop
  - Traceroute messages filtered from Primary channel display

- **Network Mapping & Route Visualization**:
  - Interactive map with \"Show Routes\" toggle checkbox
  - Weighted route lines (2-8px thickness based on segment usage)
  - Routes appearing in multiple traceroutes shown with thicker lines
  - Purple polylines matching Catppuccin theme
  - Real-time route data refresh every 10 seconds

- **Node Role Display**:
  - Role information displayed in node list (Client, Router, Repeater, etc.)
  - Role badges shown next to node names
  - Database schema updated with `role` column

- **Hops Away Tracking**:
  - Network distance display for each node
  - Shows how many hops away each node is from local node
  - Database schema updated with `hopsAway` column

- **Traceroute API Endpoints**:
  - `GET /api/traceroutes/recent` - Retrieve recent traceroutes with filtering
  - `POST /api/traceroutes/send` - Manually trigger traceroute to specific node

- **Database Enhancements**:
  - New `traceroutes` table with route path and SNR storage
  - `role` and `hopsAway` columns added to `nodes` table
  - Foreign key relationships for data integrity
  - Automatic schema migration on startup

### Changed
- Map controls repositioned to right side of interface
- Route visualization made toggleable for cleaner map view
- Traceroute data persistence for historical network analysis

### Technical Improvements
- Protobuf parsing enhanced for traceroute response handling
- Intelligent node selection algorithm for traceroute scheduling
- Optimized database queries for traceroute data retrieval

- **iPhone Messages-Style UI**: Complete redesign of channel messaging interface
  - Message bubbles with proper left/right alignment based on sender
  - Sender identification dots showing shortName with longName tooltips
  - Real-time delivery status indicators (⏳ pending → ✓ delivered)
  - Optimistic UI updates for instant message feedback

- **Enhanced Channel Management**:
  - Whitelist-based channel filtering to prevent invalid channels
  - Automatic cleanup of inappropriate channel names (WiFi SSIDs, random strings)
  - Support for known Meshtastic channels: Primary, admin, gauntlet, telemetry, Secondary, LongFast, VeryLong
  - Channel cleanup API endpoint (`POST /api/cleanup/channels`)

- **Message Acknowledgment System**:
  - Content-based message matching for accurate delivery confirmation
  - Temporary message ID handling for optimistic updates
  - Automatic replacement of temporary messages with server-confirmed ones
  - Message persistence across sessions

- **Full Docker Support**:
  - Multi-stage Docker builds for optimized production images
  - Docker Compose configuration for easy deployment
  - Persistent data volumes for database storage
  - Environment-based configuration

- **Enhanced Database Operations**:
  - Export/import functionality for data backup
  - Message and node cleanup utilities
  - Better SQLite performance with WAL mode
  - Comprehensive indexing for faster queries

- **API Improvements**:
  - RESTful endpoint structure
  - Health check and connection status endpoints
  - Comprehensive error handling and logging
  - CORS support for cross-origin requests

- **Core Functionality**:
  - Real-time Meshtastic node monitoring via HTTP API
  - Node discovery and telemetry data collection
  - Text message sending and receiving
  - Channel-based message organization

- **User Interface**:
  - React-based single-page application
  - Catppuccin Mocha dark theme
  - Responsive design for mobile and desktop
  - Real-time connection status indicator
  - Interactive telemetry graphs and node indicators
  - Node list sorting and filtering

- **Data Persistence**:
  - SQLite database for messages, nodes, and traceroutes
  - Automatic data deduplication
  - Cross-restart persistence
  - Node relationship tracking
  - Foreign key relationships for data integrity

- **Meshtastic Integration**:
  - HTTP API client for node communication
  - Enhanced protobuf message parsing
  - Automatic node discovery
  - Configuration and device data retrieval

### Fixed
- Message persistence issues (sent messages no longer disappear)
- Channel detection and invalid channel creation
- ShortName display logic improvements
- Database connection stability
- Memory leaks in protobuf parsing
- Graceful error handling for network issues
- Telemetry parsing and direct message handling
- Environment telemetry storage

### Changed
- Migrated to TypeScript for better type safety
- Enhanced message UI with iPhone Messages aesthetic
- More restrictive channel detection algorithm
- Improved project structure and organization
- Enhanced development workflow with hot reloading

### Technical Foundation
- React 18 with modern hooks and TypeScript
- Express.js backend with comprehensive API
- Better-sqlite3 for high-performance database operations
- Vite for fast development and optimized builds
- Docker with multi-stage builds for production deployment
- Comprehensive TypeScript type safety
- Enhanced error handling and logging throughout

---

## Future Enhancements

### Planned Features
- **Real-time WebSocket Updates**: Replace polling with WebSocket connections
- **Message Search**: Full-text search across message history
- **Advanced Analytics**: Network statistics and visualization dashboards
- **Mobile Application**: React Native companion app
- **Multi-node Support**: Connect to multiple Meshtastic nodes simultaneously
- **Advanced Channel Management**: Custom channel creation and PSK management
- **Plugin System**: Extensible architecture for custom functionality
- **Enhanced Authentication**: Built-in user authentication and access control