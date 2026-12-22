# Virtual Node Server

The Virtual Node Server is a powerful feature that allows multiple Meshtastic mobile apps to connect to MeshMonitor simultaneously without overwhelming your physical Meshtastic node.

::: tip Two variants
MeshMonitor exposes a virtual node for **both** mesh protocols it supports:

- **Meshtastic Virtual Node Server** — the original feature, documented in the sections below (Meshtastic TCP protocol, historical default port `4404`).
- **MeshCore Virtual Node** *(new in 4.11.0)* — connect the **MeshCore** mobile app to a managed MeshCore device over WiFi (companion protocol, default port `5000`). See [MeshCore Virtual Node](#meshcore-virtual-node).

Both are configured per source in the Dashboard and follow the same proxy model: MeshMonitor holds the single physical connection and serves every app client from its mirrored state.
:::

## Overview

The Virtual Node Server acts as a TCP proxy between your mobile devices and your physical Meshtastic node. Instead of connecting directly to your physical node (typically on port 4403), mobile apps connect to MeshMonitor's Virtual Node Server (default port 4404). MeshMonitor then manages all communication with the physical node, caching configuration data and serializing messages to prevent overload.

### Architecture

```
Mobile App 1 ┐
Mobile App 2 ├─→ Virtual Node (4404) ─→ MeshMonitor ─→ Physical Node (4403)
Mobile App 3 ┘
```

## Key Benefits

1. **Multiple Simultaneous Connections**: Connect several mobile apps without degrading performance
2. **Reduced Physical Node Load**: Message queuing and caching minimize requests to the physical node
3. **Fast Connection Setup**: Cached configuration messages (240+ messages) enable instant mobile app connection
4. **Complete UI Visibility**: All messages sent from mobile apps appear in the MeshMonitor web interface
5. **Reliable Startup**: Virtual node starts correctly even if initial physical node connection fails
6. **Connection Stability**: Optimized message queue timing (10ms delays) ensures stable mobile app connections

## How It Works

### Configuration Capture & Replay

When MeshMonitor first connects to your physical Meshtastic node, it captures approximately 240 configuration messages including:
- Node information (MyNodeInfo)
- Channel configurations
- Node list and neighbor information
- Device settings and capabilities
- Network topology

These messages are cached in memory. When a mobile app connects to the Virtual Node Server, it receives this complete cached configuration instantly, allowing the app to connect and become fully operational in seconds instead of minutes.

### Message Queue Management

Outgoing messages from mobile apps are queued and serialized with 10ms delays between messages. This prevents overwhelming the physical node with rapid-fire requests that could cause connection instability or performance degradation.

### Bidirectional Message Forwarding

The Virtual Node Server forwards the following message types in both directions:
- Text messages (TEXT_MESSAGE_APP)
- Position updates (POSITION_APP)
- Telemetry data (TELEMETRY_APP)
- Traceroute requests and responses (TRACEROUTE_APP)
- Waypoints and other data packets

### Security Filtering

For safety, the Virtual Node Server **blocks** the following administrative message types from mobile clients:
- ADMIN_APP (device configuration changes)
- NODEINFO_APP (node information updates)

This prevents mobile apps from accidentally or maliciously modifying your physical node's configuration.

## Configuration

> **Changed in 4.0:** Virtual Node is configured **per source** through the Dashboard UI. Each `meshtastic_tcp` source owns its own Virtual Node endpoint, so two sources on different nodes can each expose a VN on different ports. `ENABLE_VIRTUAL_NODE` and `VIRTUAL_NODE_PORT` now only seed the Default source on first boot (see [Headless installs](#headless-installs-first-boot-env-vars)); `VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS` is gone for good.

### Headless installs: first-boot env vars

To get a Virtual Node with no clicks in the UI (Docker, CI, sidecars), set these on the container:

```yaml
environment:
  - MESHTASTIC_NODE_IP=192.168.1.50
  - ENABLE_VIRTUAL_NODE=true
  - VIRTUAL_NODE_PORT=4404   # optional, defaults to 4404
ports:
  - "4404:4404"
```

On the first boot, MeshMonitor creates the **Default** source with this block in its config:

```json
"virtualNode": { "enabled": true, "port": 4404, "allowAdminCommands": false }
```

Rules:

- **First boot only.** The vars apply when the Default source is created. After that the saved source config owns the settings, and later restarts never change them, even if you edit or remove the vars. Use the UI (or `PUT /api/sources/:id`) to change them afterwards.
- **Needs `MESHTASTIC_NODE_IP`.** Without it the Default source is created disabled (or not at all, when the MeshCore vars are set), so a Virtual Node on it would never listen. MeshMonitor logs a warning and skips the Virtual Node.
- **`VIRTUAL_NODE_PORT` alone does nothing.** Set `ENABLE_VIRTUAL_NODE=true` (`1` and `yes` work too). A port outside `1`–`65535` logs a warning and both vars are ignored; boot carries on.
- **Admin commands are always off.** There is no env var for them. The Virtual Node port has no login, so anyone who can reach it could send admin commands to your node. If you need them, turn on **Allow admin commands** in the UI as a deliberate choice.
- Remember to publish the port (`4404:4404` above).

Pair this with `ADMIN_PASSWORD` (see [Environment Variables](/configuration/#environment-variables)) to set the first admin's password, so a headless install never runs with `changeme`.

#### MeshCore Virtual Node

A MeshCore source from the [MeshCore first-boot vars](/configuration/#meshcore-default-source) has its own pair, separate from the Meshtastic one:

```yaml
environment:
  - MESHCORE_TCP_HOST=192.168.1.60
  - MESHCORE_ENABLE_VIRTUAL_NODE=true
  - MESHCORE_VIRTUAL_NODE_PORT=5000   # optional, defaults to 5000
ports:
  - "5000:5000"
```

The source gets `"virtualNode": { "enabled": true, "port": 5000, "allowAdminCommands": false, "allowPkiExport": false, "allowPkiImport": false }`. The same rules apply: first boot only, a port alone does nothing, a bad port is ignored with a warning. It also needs a **Companion**: with `MESHCORE_DEVICE_TYPE=repeater` MeshMonitor warns and adds no Virtual Node. If both Virtual Nodes ask for the same port, the Meshtastic one keeps it and the MeshCore one is skipped with a warning.

MeshMonitor does not announce a MeshCore Virtual Node on the network (see [Network discovery](#network-discovery)), so enter its address and port in the MeshCore app by hand.

### Enabling Virtual Node on a Source

1. Open the MeshMonitor Dashboard and sign in as an admin.
2. On the source card for the `meshtastic_tcp` node you want to expose, open the kebab menu and choose **Edit**.
3. In the **Virtual Node** section, toggle **Enable Virtual Node**.
4. Enter the TCP port mobile apps should connect to (the historical default was `4404`). It must not collide with the source's upstream TCP port or another source's VN port.
5. Optionally enable **Allow admin commands** — leave off unless you trust every connected client (see [Security Filtering](#security-filtering)).
6. On a **MeshCore** source, optionally enable **Allow PKI export** or **Allow PKI import** — see [PKI private-key export](#pki-private-key-export-meshcore) and [PKI private-key import](#pki-private-key-import-meshcore) before you do.
7. Click **Save**. The endpoint hot-swaps without restarting the upstream TCP connection.

Configuration lives in the `sources.config` JSON column as:

```json
{
  "host": "192.168.1.100",
  "port": 4403,
  "virtualNode": {
    "enabled": true,
    "port": 4404,
    "allowAdminCommands": false
  }
}
```

### Network discovery

MeshMonitor can announce each Virtual Node on your local network over mDNS (Bonjour), so the Meshtastic app lists it under network devices and you don't type an address. The entry takes your source's name with **(MM Virtual Node)** on the end. Only Meshtastic Virtual Nodes are announced; a MeshCore Virtual Node is not.

Two things must be true:

1. **Announce on the local network** is on for the source (**Dashboard → Edit Source → Virtual Node**). It starts on, except on a source with **Allow admin commands** turned on. There it starts off, because the Virtual Node port has no login and announcing it makes it easy to find. You can still turn it on; the form then warns you.
2. MeshMonitor can reach your network's multicast traffic. That depends on how you run it:

| How you run MeshMonitor | What to do |
|---|---|
| Desktop app, Windows | Nothing. Allow the firewall prompt the first time. |
| Desktop app, macOS | Nothing. Allow **Local Network** access when asked. |
| Proxmox LXC | Nothing. |
| Bare metal | Nothing. |
| Docker on Linux, bridge network (the default) | Install a small file on the host. See [below](#docker-on-linux-bridge-network). |
| Docker on Linux, host or macvlan network | Set `MDNS_ANNOUNCE=true`. |
| Kubernetes (Helm) | Set `hostNetwork: true` and `MDNS_ANNOUNCE=true`. |
| Docker Desktop on Windows or macOS | Not available. Enter the address by hand. |

The **Info** tab shows a **Network discovery** line for each Virtual Node: the name it is announced under, or why it is not announced.

#### Desktop app (Windows)

Discovery starts as soon as you enable a Virtual Node. Windows may ask whether to let the app through the firewall; choose **Allow** for private networks. The prompt may name Node.js or `node.exe`, which runs MeshMonitor's server. If you dismissed it, open **Windows Security → Firewall & network protection → Allow an app through firewall** and tick that entry for **Private**.

#### Desktop app (macOS)

Discovery starts as soon as you enable a Virtual Node. macOS asks once for permission to use your local network. If you declined, turn it on under **System Settings → Privacy & Security → Local Network**.

#### Proxmox LXC and bare metal

Nothing to set. To turn discovery off for the whole install, add `MDNS_ANNOUNCE=false` to `/etc/meshmonitor/meshmonitor.env` (LXC) or your own env file, then run `systemctl restart meshmonitor`.

On a host with more than one network, set `MDNS_INTERFACE` to the interface name or address to announce on. `BIND_ADDRESS` does not change where MeshMonitor announces, since the Virtual Node listens on every interface.

#### Docker on Linux: bridge network {#docker-on-linux-bridge-network}

A container on Docker's bridge network cannot send announcements to your LAN, so the Docker host sends them instead. The host needs Avahi (`sudo apt install avahi-daemon` on Debian and Ubuntu).

1. Open **Dashboard → Edit Source → Virtual Node**, with **Enable Virtual Node** and **Announce on the local network** on.
2. In **Local network discovery**, check **Host port**. Change it if your compose file maps a different host port, for example `4405:4404`.
3. Click **Copy install command** and run it on the Docker host, or click **Download file** and copy the file to `/etc/avahi/services/`. Avahi picks it up without a restart.
4. Check it on the host: `avahi-browse -rt _meshtastic._tcp`.

The file does not update itself. If you rename the source, change the port or turn the Virtual Node off, generate it again or delete it.

#### Docker on Linux: host network {#docker-on-linux-host-network}

```yaml
services:
  meshmonitor:
    image: ghcr.io/yeraze/meshmonitor:latest
    network_mode: host
    # no ports: section; it has no effect with host networking
    environment:
      - MDNS_ANNOUNCE=true
      - ALLOWED_ORIGINS=http://<host-ip>:3001
      - APPRISE_HOST=127.0.0.1   # keep the built-in Apprise API off your LAN
```

With host networking the web UI is on port 3001, not 8080, unless you set `PORT` (for example `PORT=8080`, with `ALLOWED_ORIGINS` to match). The Virtual Node listens on the port set on the source. Every other port MeshMonitor opens is on the host too, which is why the example keeps Apprise on `127.0.0.1`. Other containers in the same compose file are no longer reachable by service name; publish their ports on `127.0.0.1` and point MeshMonitor there. The [Docker Compose configurator](/configurator) does this for you when you pick **Host networking** under **Make it discoverable**.

#### Docker on Linux: macvlan

Give the container its own LAN address with a macvlan network and set `MDNS_ANNOUNCE=true`. No file on the host is needed.

#### Kubernetes (Helm)

```yaml
hostNetwork: true
extraEnv:
  - name: MDNS_ANNOUNCE
    value: "true"
```

`hostNetwork: true` also sets `dnsPolicy: ClusterFirstWithHostNet`. It opens every port the pod listens on at the node's address. Without it, enter the Virtual Node's LoadBalancer or NodePort address by hand.

#### Docker Desktop (Windows, macOS)

Docker Desktop runs containers in a virtual machine that your LAN's discovery traffic does not reach. Enter the address by hand, or run the [desktop app](/configuration/desktop) instead.

#### Settings

| Variable | Default | Meaning |
|---|---|---|
| `MDNS_ANNOUNCE` | `auto` | `auto` announces everywhere except inside Docker and Kubernetes. `true` and `false` force it on or off. |
| `MDNS_INTERFACE` | unset | Announce on one interface only (name or address). |

#### It doesn't show up in the app {#it-doesn-t-show-up-in-the-app}

- The phone must be on the same network and VLAN as MeshMonitor. Discovery does not cross routers or most VPNs.
- Guest Wi-Fi and access points with client isolation block it.
- In the Android app, check that network device scanning is on.
- On iPhone, the Meshtastic app needs **Local Network** permission (**Settings → Privacy & Security → Local Network**).
- In MeshMonitor, the **Network discovery** line on the **Info** tab says whether the source is announced, and why not.

### PKI private-key export (MeshCore)

Some tools authenticate *as the node itself* rather than talking to it — Remote-Terminal's
community MQTT bridge is one — and ask the connected radio for its Ed25519 private key via
`ExportPrivateKey(23)`. Without support for that command the Virtual Node returned
"unsupported", which those tools report as connecting through a proxy that will not forward
the key-export command.

**Allow PKI export** (`virtualNode.allowPkiExport`, MeshCore sources only, default **off**)
serves that request from the same key the existing REST export route uses. Each export writes
an audit row.

```json
{
  "virtualNode": {
    "enabled": true,
    "port": 5000,
    "allowPkiExport": false
  }
}
```

Read this before turning it on:

- **The Virtual Node port has no client authentication.** Anything that can reach the port and
  is allowed to ask will receive the key.
- **The private key is the node's identity.** A client holding it can permanently impersonate
  your node — this is a strictly larger grant than admin commands, which only change the node.
  For that reason it is a **separate** switch from **Allow admin commands**; enabling one never
  enables the other.
- **Leave it off unless a specific tool needs it, on a network you trust.** With the gate off
  the Virtual Node answers `Disabled`, byte-identical to firmware compiled without
  `ENABLE_PRIVATE_KEY_EXPORT`, so a client shows an accurate "unavailable" rather than hanging.

The **Info** tab shows a **PKI Export** row so you can see the current state at a glance.

### PKI private-key import (MeshCore)

*Since 4.16 (#5350).* The MeshCore app can restore a backed-up identity by sending
`ImportPrivateKey(24)`. **Allow PKI import** (`virtualNode.allowPkiImport`, MeshCore sources
only, default **off**) relays that key to the physical node, which then *becomes* whoever
holds it.

- **It is irreversible.** The node's old identity is gone unless you exported it first.
  Contacts on the mesh see a different node afterwards.
- **The Virtual Node port has no client authentication.** Anyone who can reach the port could
  replace your node's identity with a key of their choosing.
- **It is a separate switch** from **Allow PKI export** and **Allow admin commands**; enabling
  one never enables the others. Turn it on only for the restore, then turn it off again.
- With the gate off the Virtual Node answers `Disabled`, byte-identical to firmware compiled
  without `ENABLE_PRIVATE_KEY_IMPORT`. With it on, the node's own firmware must also support
  import, or the app gets an error. Each import writes an audit row.

The **Info** tab shows a **PKI Import** row next to **PKI Export**.

### Docker Compose Example

```yaml
services:
  meshmonitor:
    image: ghcr.io/yeraze/meshmonitor:latest
    container_name: meshmonitor
    ports:
      - "8080:3001"      # Web interface
      - "4404:4404"      # Virtual Node endpoint (enable on the source after first boot)
    volumes:
      - meshmonitor-data:/data
    environment:
      - MESHTASTIC_NODE_IP=192.168.1.100   # auto-creates default source on first boot
    restart: unless-stopped

volumes:
  meshmonitor-data:
```

On first boot MeshMonitor auto-creates a default `meshtastic_tcp` source from `MESHTASTIC_NODE_IP`. Virtual Node is **off** by default — enable it via Dashboard → Edit Source as described above. Expose the VN port in your compose/Helm config so it's reachable when you turn it on.

### Kubernetes/Helm Example

The chart's `service.port`/`service.targetPort` cover the web UI only. Add each
Virtual Node port you enable to `service.extraPorts` (available since #5416) so
it's opened on both the container and the Service — otherwise the port exists
only inside the pod's network namespace and mobile apps outside the cluster
can't reach it:

```yaml
env:
  meshtasticNodeIp: "192.168.1.100"

service:
  type: LoadBalancer
  extraPorts:
    - name: virtual-node
      port: 4404
      targetPort: 4404
```

After the pod starts, open the Dashboard and enable Virtual Node on the auto-created source, using the same port number you listed above.

#### Pinning the LoadBalancer IP

Mobile apps connect to a fixed address, so you usually want the Virtual Node on
a stable IP. Most bare-metal load balancers pick the IP from a Service
annotation, which the chart passes through with `service.annotations`:

| Load balancer | Annotation |
|---------------|------------|
| MetalLB 0.13+ | `metallb.io/loadBalancerIPs` (older: `metallb.universe.tf/loadBalancerIPs`) |
| kube-vip | `kube-vip.io/loadbalancerIPs` |
| Cilium LB-IPAM | `lbipam.cilium.io/ips` |

```yaml
service:
  type: LoadBalancer
  annotations:
    metallb.io/loadBalancerIPs: 192.168.1.240
  extraPorts:
    - name: virtual-node
      port: 4404
      targetPort: 4404
```

The chart also exposes `service.loadBalancerIP`, `loadBalancerClass`,
`loadBalancerSourceRanges` and `externalTrafficPolicy`, plus a `nodePort` on
each port for `type: NodePort`. `loadBalancerIP` is deprecated in Kubernetes in
favour of the annotations above, but some load balancers still honour it.

::: warning k3s ServiceLB
k3s's built-in ServiceLB (klipper-lb) cannot pin an IP: it answers on the
node IPs. To choose the address, install MetalLB, kube-vip or Cilium LB-IPAM
(and start k3s with `--disable servicelb`), or use `type: NodePort` and connect
to a node's IP.
:::

#### Web UI behind an Ingress, Virtual Node on a LoadBalancer

An Ingress (or Gateway API HTTPRoute) can't carry Virtual Node traffic: it
proxies HTTP, while the Virtual Node speaks the raw Meshtastic TCP protocol. To
keep the web UI on ClusterIP behind your Ingress and put only the Virtual Node
port(s) on a LoadBalancer, enable the chart's separate `virtualNodeService`. It
selects the same pod, has its own type, annotations and load-balancer fields,
and adds a matching container port for each entry (a port already listed in
`service.extraPorts` is not added twice):

```yaml
service:
  type: ClusterIP

ingress:
  enabled: true
  # ...hosts/tls as usual

virtualNodeService:
  enabled: true
  type: LoadBalancer
  annotations:
    metallb.io/loadBalancerIPs: 192.168.1.241
  ports:
    - name: virtual-node
      port: 4404
      targetPort: 4404
```

## Mobile App Setup

With [network discovery](#network-discovery) working, the app lists the Virtual Node under network devices as your source's name followed by **(MM Virtual Node)**; tap it instead of the steps below.

### iOS (Official Meshtastic App)

1. Open the Meshtastic iOS app
2. From the Connection screen, tap **Manual**
3. Select **TCP** as the connection type
4. Enter your MeshMonitor server details:
   - **Address**: Your MeshMonitor server IP or hostname
   - **Port**: `4404` (or the port you configured on the source)
5. Tap **Connect**

The app will connect to MeshMonitor's Virtual Node Server instead of directly to your physical node.

### Android (Official Meshtastic App)

1. Open the Meshtastic Android app
2. Tap the **+** button to add a new device
3. Select **Network (TCP)** as the connection method
4. Enter your server information:
   - **Address**: Your MeshMonitor server IP
   - **Port**: `4404`
5. Tap **Connect**

## Use Cases

### Home Network with Multiple Users

Perfect for families or groups where multiple people want to use the Meshtastic mobile app simultaneously:

```
Family's phones ──→ Virtual Node ──→ MeshMonitor ──→ Home mesh node
```

### Testing and Development

Developers can connect multiple test devices without overwhelming a single physical node:

```
Test Device 1 ┐
Test Device 2 ├──→ Virtual Node ──→ MeshMonitor ──→ Test node
Test Device 3 ┘
```

### Remote Access

Users can connect to your mesh network remotely via the Virtual Node Server (ensure proper security measures are in place):

```
Remote App ──→ Internet ──→ VPN/Port Forward ──→ Virtual Node ──→ MeshMonitor ──→ Local node
```

## Monitoring and Troubleshooting

### Checking Virtual Node Status

The Virtual Node Server logs its startup and connection events. Check your MeshMonitor logs:

```bash
# Docker logs
docker logs meshmonitor | grep -i "virtual"

# Look for messages like:
# "Starting virtual node server on port 4404..."
# "Virtual node server listening on 0.0.0.0:4404"
# "Virtual node: client connected"
```

### Connection Problems

**Mobile app can't connect:**

1. Verify the Virtual Node is enabled on the correct source. Hit `/api/virtual-node/status` (requires auth) — the response is `{ "sources": [ { sourceId, sourceName, enabled, isRunning, clientCount, clients } ] }`. Any source with `enabled: true` and `isRunning: true` is accepting connections. You can also see a `VN:<port>` badge on the source card in the Dashboard sidebar.

2. Check that the VN port is exposed in your Docker configuration

3. Ensure firewall rules allow TCP traffic on port 4404:
   ```bash
   # Linux/iptables
   sudo iptables -I INPUT -p tcp --dport 4404 -j ACCEPT

   # macOS
   # System Preferences > Security & Privacy > Firewall > Firewall Options

   # Windows
   # Windows Defender Firewall > Advanced Settings > Inbound Rules > New Rule
   ```

4. Test port accessibility:
   ```bash
   # From mobile device or another machine
   telnet <meshmonitor-ip> 4404
   # Or
   nc -zv <meshmonitor-ip> 4404
   ```

**Mobile app connects but doesn't receive data:**

1. Check that MeshMonitor is connected to the physical node
2. Review logs for configuration capture completion:
   ```bash
   docker logs meshmonitor | grep -i "config.*complete"
   ```
3. Verify the physical node is reachable from MeshMonitor

**Messages from mobile app don't appear in web UI:**

This was fixed in v2.13.0. Ensure you're running the latest version:
```bash
docker pull ghcr.io/yeraze/meshmonitor:latest
docker compose up -d
```

### Performance Tuning

The Virtual Node Server is optimized for stable connections with:
- 10ms message queue delays (prevents node overload)
- 240 cached configuration messages (ensures fast client connection)
- Automatic reconnection handling

These values are tuned for optimal performance and typically don't require adjustment.

## Security Considerations

### Network Exposure

By default, the Virtual Node Server listens on `0.0.0.0` (all interfaces). Consider these security measures:

**1. Firewall Rules**

Restrict access to known IPs:
```bash
# Allow only local network
sudo iptables -A INPUT -p tcp --dport 4404 -s 192.168.1.0/24 -j ACCEPT
sudo iptables -A INPUT -p tcp --dport 4404 -j DROP
```

**2. VPN Access**

Use a VPN (WireGuard, OpenVPN, Tailscale) instead of exposing the port to the internet:
```yaml
# Expose only to VPN interface
services:
  meshmonitor:
    ports:
      - "8080:3001"
      - "10.0.0.1:4404:4404"  # Only listen on VPN interface
```

**3. Authentication**

The Meshtastic protocol itself does not include authentication at the TCP level. Security relies on:
- Network-level access control (firewalls, VPNs)
- Mesh network encryption keys
- Channel-specific PSK (Pre-Shared Keys)

### Administrative Command Blocking

The Virtual Node Server automatically blocks these administrative commands from mobile clients:
- ADMIN_APP: Prevents configuration changes to the physical node
- NODEINFO_APP: Prevents node information updates

Text messages, positions, telemetry, and traceroutes are allowed and work normally.

## Advanced Configuration

### Custom Port

Edit the source in the Dashboard and change the Virtual Node port field. Be sure to publish the new port in your compose/Helm config so it's reachable from outside the container. Ports must be unique across sources — the API rejects collisions with a 409.

### Disabling Virtual Node

Edit the source in the Dashboard and uncheck **Enable Virtual Node**, then save. The endpoint shuts down without restarting the upstream TCP connection.

### Multiple Sources in One MeshMonitor Instance

MeshMonitor 4.0 supports multiple sources in a single instance — you no longer need to run multiple containers to expose multiple Meshtastic nodes. Add each node as its own source in the Dashboard and enable Virtual Node on each with a unique port:

```yaml
services:
  meshmonitor:
    image: ghcr.io/yeraze/meshmonitor:latest
    ports:
      - "8080:3001"
      - "4404:4404"   # Source A virtual node
      - "4405:4405"   # Source B virtual node
    volumes:
      - meshmonitor-data:/data

volumes:
  meshmonitor-data:
```

Then in the Dashboard: add two `meshtastic_tcp` sources pointing at each physical node and enable Virtual Node on each with the matching port (4404 for A, 4405 for B). Mobile apps connect to the appropriate port to reach the corresponding node.

### Missed-message replay (Meshtastic) {#missed-message-replay-meshtastic}

A phone app that sleeps misses the messages that arrive meanwhile. Turn on
**Settings → Virtual Node message replay** (default **off**, applies to every
Meshtastic source) and MeshMonitor re-sends the stored text messages when the
app reconnects.

- **One mark per client IP:** MeshMonitor tracks when it last heard from each
  IP and replays from 10 minutes before that. A client that stays connected,
  such as the MQTT Proxy sidecar, does not affect a phone that is offline. You
  do not need to pin or exclude the sidecar's IP.
- **New IPs:** the first connection from an IP gets the last 24 hours. A phone
  that moves between LAN and VPN may be sent messages it already has; the app
  drops those by packet ID. An IP not seen for 30 days counts as new.
- **Shared IPs:** clients that reach MeshMonitor through the same NAT address
  share one mark.
- **Limits:** at most the newest 2,000 messages per connection. Localhost and
  the IPs in **Never replay to these IPs** (or `VN_REPLAY_EXCLUDE_IPS`) never
  receive a replay.
- **No airtime:** replay only uses the network link to the app.

## Technical Details

### Connection Flow

1. **Client Connection**: Mobile app establishes TCP connection to port 4404
2. **Config Replay**: Virtual Node Server immediately sends cached configuration (MyNodeInfo, channels, nodes)
3. **Client Ready**: Mobile app transitions through "Communicating" phase and becomes fully operational
4. **Bidirectional Forwarding**: Messages flow in both directions with queue management
5. **Graceful Disconnect**: When client disconnects, resources are cleaned up automatically

### Message Processing

**Inbound (from physical node):**
```
Physical Node → MeshMonitor → Virtual Node → All Connected Clients
```

**Outbound (from mobile apps):**
```
Mobile App → Virtual Node Queue (10ms delays) → MeshMonitor → Physical Node
```

### Protocol Compatibility

The Virtual Node Server implements the Meshtastic TCP streaming protocol:
- 4-byte framed packets: `[0x94][0x93][LEN_MSB][LEN_LSB][PROTOBUF]`
- Binary protobuf payload (FromRadio/ToRadio messages)
- Compatible with official Meshtastic mobile apps (iOS, Android, Python CLI)

## Frequently Asked Questions

### Can I use the Virtual Node with meshtasticd?

Yes! If you're using meshtasticd (virtual Meshtastic node daemon), MeshMonitor's Virtual Node Server works perfectly as a proxy:

```
Mobile Apps → Virtual Node (4404) → MeshMonitor → meshtasticd (4403)
```

### Does the Virtual Node work with HTTP API calls?

No. The Virtual Node Server uses the Meshtastic TCP protocol (binary protobuf messages), not HTTP. It's designed specifically for Meshtastic mobile apps and TCP clients.

For HTTP access, use MeshMonitor's web interface or explore the `/api` endpoints in the running application.

### What happens if MeshMonitor restarts?

Mobile apps will disconnect when MeshMonitor restarts. They should automatically attempt to reconnect. When MeshMonitor comes back online, the Virtual Node Server starts, captures configuration from the physical node, and accepts new connections.

### Can I disable the Virtual Node and use direct connections?

Yes. In the Dashboard, edit the source and uncheck **Enable Virtual Node**, then connect your mobile apps directly to the physical node on port 4403. However, this means:
- Only one mobile connection may be stable
- No configuration caching
- Messages from mobile apps won't appear in MeshMonitor's web UI

### Is there a limit to how many mobile apps can connect?

There's no hard-coded limit, but practical considerations apply:
- Each connection consumes memory (cached config messages)
- More clients = more outgoing messages queued
- Your physical node's processing capacity is the real bottleneck

In practice, 3-5 simultaneous mobile connections work well. Beyond that, you may experience delays as the message queue grows.

## MeshCore Virtual Node

*New in 4.11.0.*

The **MeshCore Virtual Node** brings the same proxy model to MeshCore. A MeshCore device that MeshMonitor already manages (a TCP companion, or a USB/serial device) can be exposed as a virtual node that the **MeshCore mobile app** connects to over your local WiFi — no separate BLE or serial pairing required, and multiple people on the LAN can connect at once while every message and contact stays mirrored in the MeshMonitor web UI.

### How it differs from the Meshtastic Virtual Node

- **Protocol**: it speaks the MeshCore **companion wire protocol** (the same framing the MeshCore app uses over BLE/serial), not Meshtastic protobuf-over-TCP.
- **Default port**: `5000` (the Meshtastic VN historically defaulted to `4404`). The port is configurable and must be unique across all sources.
- **Synthesised, not replayed**: rather than replaying a captured config stream, MeshMonitor answers each app request from its mirrored per-source state — node identity, contacts, channels, and battery are served from MeshMonitor's database and live device state, and outgoing messages are forwarded to the real node.

```
MeshCore App 1 ┐
MeshCore App 2 ├─→ MeshCore Virtual Node (5000) ─→ MeshMonitor ─→ Physical MeshCore Node
MeshCore App 3 ┘
```

### What works

- **Identity & device info** — the app connects, shows the node's identity, and reads device/firmware info.
- **Contacts** — served from the durable per-source contact list (so the app sees the full set even when the live companion read is flaky).
- **Channels & battery** — channel info (including PSK) and the local node's battery level.
- **Messaging** — incoming channel and direct messages are pushed to the app; outgoing **direct** and **channel** text messages are forwarded to the real node, unless the source is in [receive-only mode](#safety-receive-only-mode).
- **Channel messages MeshMonitor sends are mirrored to every connected app.** A channel message you send from the MeshMonitor web UI — or that another connected client sends — is pushed to all the *other* connected clients, so each one shows the same conversation. The client that actually sent the message is skipped, because its app already displayed it locally when you hit send.

::: info Direct messages you send are not mirrored
This mirroring covers **channel** messages only. The companion protocol has no
frame for "a DM this node sent" — `CONTACT_MSG_RECV` means *received from* a
contact — so a DM sent from the web UI (or from another connected client) cannot
be represented to the app without either attributing it to yourself, which no
real companion ever does, or fabricating a reply from its recipient. Those DMs
stay visible in MeshMonitor's own message history.
:::

### Enabling MeshCore Virtual Node on a Source

1. Open the MeshMonitor Dashboard and sign in as an admin.
2. On the **MeshCore** source card, open the kebab menu and choose **Edit**.
3. In the **Virtual Node** section, toggle **Enable Virtual Node**.
4. Enter the **TCP port** the MeshCore app should connect to. Leave it blank to use the default `5000`. It must not collide with another source's virtual-node port.
5. Optionally enable **Allow admin commands** — leave this **off** unless you trust every connected client (see [Safety](#safety-admin-commands) below).
6. Optionally enable **Replay missed messages on reconnect** (see [Missed-message replay](#missed-message-replay-meshcore) below).
7. Click **Save**. The endpoint hot-swaps without restarting the upstream connection to the device.

Configuration lives in the source's `config.virtualNode` JSON:

```json
{
  "virtualNode": {
    "enabled": true,
    "port": 5000,
    "allowAdminCommands": false
  }
}
```

As with the Meshtastic VN, expose the port in your Docker/Helm config so it's reachable when you enable it:

```yaml
services:
  meshmonitor:
    image: ghcr.io/yeraze/meshmonitor:latest
    ports:
      - "8080:3001"      # Web interface
      - "5000:5000"      # MeshCore Virtual Node endpoint
    volumes:
      - meshmonitor-data:/data
    restart: unless-stopped

volumes:
  meshmonitor-data:
```

### MeshCore App Setup

In the MeshCore mobile app, add a new device using the **TCP / network** connection option and point it at your MeshMonitor server's IP/hostname on the port you configured (default `5000`). MeshMonitor must already be connected to the physical MeshCore device.

### Missed-message replay (MeshCore) {#missed-message-replay-meshcore}

A phone app that is closed, asleep or out of range misses the messages that
arrive meanwhile. With **Replay missed messages on reconnect**
(`virtualNode.replayMessages`, per source, default **off**), MeshMonitor hands
the app the messages it stored while the app was away, the next time it
connects. This switch is separate from the global **Virtual Node message
replay** setting, which applies to Meshtastic sources only.

- **What is replayed:** received channel messages and DMs, and channel
  messages sent from MeshMonitor (the same messages a connected app gets live).
  DMs you sent are not replayed, for the reason in the note above. Room-server
  posts are not replayed either, because a room server re-sends its own posts
  when you log in. Senders on your ignore or block lists are skipped.
- **How:** through the app's normal message queue. MeshMonitor pushes "message
  waiting" and the app pulls the backlog one message at a time, oldest first,
  with the original sender, channel and time.
- **No duplicates, no gaps:** MeshCore message frames carry no message id, so
  the app cannot discard repeats on its own. MeshMonitor counts a message as
  delivered only when the app asks for the next one, so a connection that drops
  mid-replay re-sends at most one message and skips none.
- **One place per device:** each client IP keeps its own place, so a phone
  catching up does not affect a tablet or desktop that is still offline.
  Devices on a VPN such as Tailscale keep a stable IP, which suits this well.
  The **first** connection from an IP only starts tracking and replays
  nothing, since MeshMonitor cannot know what that app already holds. An IP not
  seen for 30 days is forgotten.
- **Limits:** at most the newest 2,000 messages per connection. Localhost and
  the IPs in **Settings → Virtual Node message replay → Never replay to these
  IPs** (or `VN_REPLAY_EXCLUDE_IPS`) never receive a replay, which keeps
  loggers and scripts out of it.
- **No airtime:** replay only travels the network link to the app. Nothing is
  sent over LoRa.

### Safety: admin commands

By default the MeshCore Virtual Node is **read-and-message only**: read operations and sending text messages are allowed, but configuration-mutating commands (set radio params, set advert name, import private key, reboot, set channel, set TX power, etc.) are **blocked** and rejected back to the app. Exporting the device's private key is **always blocked**, regardless of settings.

Enabling **Allow admin commands** forwards those configuration commands through to the real node. Only enable it on a trusted LAN where you control every device that can reach the port — any connected app would then be able to reconfigure your node.

*Since 4.16 (#5350).* The same toggle also covers contact-list edits and reboot, because the node's contact list is shared with everyone who uses this source in MeshMonitor:

| App action | Allow admin commands off | Allow admin commands on |
|------------|--------------------------|-------------------------|
| Delete contact | Refused | Removes it from the node and from MeshMonitor |
| Rename contact / toggle favourite | Refused | Applied (favourites follow MeshMonitor's own favourite) |
| Reset path | Refused | Clears the cached route |
| Import contact (URL / QR) | Refused | Adds the contact |
| Reboot node | Refused | Reboots the node; MeshMonitor reconnects |
| Share contact, export contact, read stats | Allowed | Allowed |
| Import private key | Refused unless **Allow PKI import** is on (separate switch, see above) | Same |
| Raw-data send | Always refused | Always refused |

Setting a manual route or per-contact telemetry permissions from the app is not relayed; use the MeshMonitor web UI for those. Share contact sends one zero-hop advert, so receive-only mode refuses it.

### Safety: receive-only mode

*New in 4.14 (#4547).* When the source has [Receive-only mode](/features/meshcore-receive-only) turned on, the Virtual Node keeps serving reads — identity, contacts, channels, message sync, device info, battery, time, config setters, PKI export where enabled, and the live OTA packet feed — but refuses the nine commands that would transmit (sending messages, self-adverts, remote logins, trace path, telemetry and status requests, and neighbour requests). A connected app gets a clean, immediate refusal instead of a silent drop or a hung request.

This is independent of **Allow admin commands** and **Allow PKI export** — receive-only blocks *transmission*, those two gate *configuration and key export*. All three can be set independently.

### Status & Troubleshooting

- **App can't connect**: confirm the source is connected to the physical device and the virtual node is enabled, that the port is published in your container config, and that a firewall isn't blocking it. The Dashboard source card shows a virtual-node badge when it's listening.
- **Contacts look incomplete**: the list is seeded from MeshMonitor's stored per-source contacts on connect, so reconnecting the source (or letting it complete a contact sync) fills it in.
- **A config change from the app did nothing**: that's expected unless **Allow admin commands** is enabled — config-mutating commands are blocked by default.

## Version History

- **v4.11.0**: MeshCore Virtual Node added — connect the MeshCore mobile app to a managed MeshCore device over WiFi (default port 5000)
- **v2.13.0**: Virtual Node Server officially released with capture/replay and connection stability improvements
- **v2.12.x**: Virtual Node Server beta testing and refinements

## See Also

- [Getting Started Guide](/getting-started) - Basic MeshMonitor setup
- [Configuration Overview](/configuration/index) - All configuration options
- [Production Deployment](/configuration/production) - Best practices for production use
