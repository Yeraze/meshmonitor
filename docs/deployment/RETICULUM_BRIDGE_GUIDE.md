# Reticulum Bridge Deployment

MeshMonitor can attach to a [Reticulum Network Stack](https://reticulum.network/) (RNS)
deployment through a small sidecar image, `meshmonitor-rns-bridge`. This page covers
deploying that sidecar with Docker Compose and Kubernetes/Helm. For the bridge's own
architecture, wire protocol, and full environment-variable reference, see
[`bridge/README.md`](https://github.com/Yeraze/meshmonitor/blob/main/bridge/README.md) in
the repository, this page is the deployment-focused companion to it.

## Why a separate image

`rns`/`lxmf` are distributed under the **Reticulum License**, a source-available license
that is **not** OSI-approved (it restricts certain uses and carries redistribution terms
incompatible with MeshMonitor's BSD-3 codebase). To keep that license entirely out of the
main application:

- `meshmonitor-rns-bridge` ships as its own image, built from
  [`bridge/Dockerfile`](https://github.com/Yeraze/meshmonitor/blob/main/bridge/Dockerfile),
  published from its own CI workflow
  ([`.github/workflows/reticulum-bridge.yml`](https://github.com/Yeraze/meshmonitor/blob/main/.github/workflows/reticulum-bridge.yml))
  **never** from the main image's build/publish workflow.
- RNS/LXMF are never added to `package.json` and never imported from `src/**`.
- The bridge talks to MeshMonitor's Node backend only over a local WebSocket (JSON
  protocol), no RNS/LXMF code or license obligation crosses that boundary.

Full disclosure: [`bridge/NOTICE`](https://github.com/Yeraze/meshmonitor/blob/main/bridge/NOTICE).

## Two connection modes

- **`attach`** (recommended if you already run Reticulum), the bridge attaches to your
  existing `rnsd`/shared Reticulum instance as a client. Needs a readable RNS config
  directory (typically `~/.reticulum`) and, because the shared-instance RPC socket binds to
  `127.0.0.1`, host networking. Safe by design: client instances never open interfaces
  themselves, so attaching cannot double-open a serial port or otherwise disturb your
  running `rnsd`.
- **`tcp_peer`**, the bridge runs its own standalone RNS instance and dials out to one or
  more `TCPClientInterface` peers. No local `rnsd`, no config-dir mount, no host networking
  — but you lose the interface-stats/RSSI data that only a shared instance's local
  interfaces expose.

## Docker Compose

An opt-in overlay,
[`docker-compose.reticulum.yml`](https://github.com/Yeraze/meshmonitor/blob/main/docker-compose.reticulum.yml),
adds the `meshmonitor-rns-bridge` service alongside your existing `docker-compose.yml`:

```bash
BRIDGE_TOKEN=changeme docker compose -f docker-compose.yml -f docker-compose.reticulum.yml up -d
```

(Or set `BRIDGE_TOKEN` in your `.env` file instead of the shell, the overlay requires it and
fails fast with a clear message if it's unset.)

The overlay ships pre-configured for **attach mode**. It changes two services:

```yaml
services:
  meshmonitor-rns-bridge:
    image: ghcr.io/yeraze/meshmonitor-rns-bridge:latest
    network_mode: host
    user: "${RNS_UID:-1000}:${RNS_GID:-1000}"
    volumes:
      - ${HOME}/.reticulum:/rns
    environment:
      RNS_MODE: attach
      RNS_CONFIG_DIR: /rns
      LXMF_STORAGE_DIR: /rns/meshmonitor-lxmf
      BRIDGE_HOST: 127.0.0.1
      BRIDGE_PORT: "8765"
      BRIDGE_TOKEN: ${BRIDGE_TOKEN:?set a token}

  meshmonitor:
    network_mode: host
    ports: !reset []
    environment:
      ALLOWED_ORIGINS: ${ALLOWED_ORIGINS:-http://localhost:3001}
```

Then, in MeshMonitor (Dashboard → Sources), add a Reticulum source pointing its bridge URL
at `ws://127.0.0.1:8765` with the same token as `BRIDGE_TOKEN`.

### Attach mode puts MeshMonitor on host networking

The bridge needs host networking to reach `rnsd`'s shared instance on `127.0.0.1`. MeshMonitor
must share the same network namespace, or `127.0.0.1` inside the `meshmonitor` container
points at the container itself and the source fails with
`failed to open WebSocket connection to bridge` (`BRIDGE_UNREACHABLE`). The overlay moves
`meshmonitor` onto `network_mode: host` for you. That changes a few things:

- **The UI is on port 3001, not 8080.** Host networking does not publish ports, so the
  base file's `8080:3001` mapping is dropped (the `!reset` tag needs Docker Compose 2.24.4 or
  later). The container's start-up config pins `PORT=3001`, so setting `PORT=` on the
  `meshmonitor` service has no effect. Put a reverse proxy in front if you need another port.
- **`ALLOWED_ORIGINS` must use `:3001`.** The overlay defaults it to `http://localhost:3001`.
  Set `ALLOWED_ORIGINS` in your shell or `.env` to override it, e.g.
  `http://192.168.1.10:3001` or your reverse-proxy origin.
- **Other listeners move to the host too.** The embedded MQTT broker (1883) and any Virtual
  Node ports must be free on the host.

### The RNS config dir must be writable by the bridge

RNS writes into `<configdir>/storage` even as a shared-instance client, so the overlay mounts
`~/.reticulum` **read-write**. A `:ro` mount fails at attach with
`[Errno 30] Read-only file system: '/rns/storage'`.

The bridge image runs as its own unprivileged user, so the overlay runs it as the uid:gid
that owns the config dir instead (normally the user that runs `rnsd`). Set `RNS_UID` and
`RNS_GID` in your shell or `.env`:

- your own `~/.reticulum`: `RNS_UID=$(id -u)` and `RNS_GID=$(id -g)` (the default is
  `1000:1000`)
- a root `rnsd` using `/root/.reticulum`: `RNS_UID=0`, `RNS_GID=0`, and change the volume
  source to `/root/.reticulum`

A wrong uid fails at attach with `Permission denied` (`CONFIGDIR_UNREADABLE`).

### tcp_peer mode

To switch to **tcp_peer mode**, edit the overlay:

1. In `meshmonitor-rns-bridge`, remove `network_mode: host` and `user:`.
2. Replace the `${HOME}/.reticulum:/rns` volume with `rns-bridge-home:/home/bridge` (the
   overlay already declares that named volume). Don't remove the volume entirely, see
   [Persisting the bridge identity](#persisting-the-bridge-identity).
3. Publish a port instead: `ports: ["8765:8765"]`.
4. Change `RNS_MODE` to `tcp_peer`, drop `RNS_CONFIG_DIR` and `LXMF_STORAGE_DIR`, and add
   `RNS_TCP_PEERS: host:port[,host:port...]` (e.g.
   `amsterdam.connect.reticulum.network:4965`). Without `LXMF_STORAGE_DIR` the identity goes
   to `$HOME/lxmf-storage` (`/home/bridge/lxmf-storage`), which the volume from step 2 keeps.
5. Delete the `meshmonitor:` block, so MeshMonitor stays on its normal network and ports.
   Point the source's bridge URL at `ws://meshmonitor-rns-bridge:8765`, and add
   `meshmonitor-rns-bridge` to `RETICULUM_BRIDGE_ALLOWED_HOSTS` if you set that variable.

### Persisting the bridge identity

Each Reticulum source's LXMF identity (its private key) lives **only** on the bridge's
filesystem, in `LXMF_STORAGE_DIR`. MeshMonitor's database never stores it. If that directory
isn't on a volume, recreating the container (for example after pulling a new image) creates a
new identity. The source's LXMF address changes, peers that had the old address can no longer
reach it, and some may log `Decryption with ratchets failed` for a while.

- **attach mode**: the overlay sets `LXMF_STORAGE_DIR: /rns/meshmonitor-lxmf`, so the identity
  is kept in your mounted `~/.reticulum`. That directory is already persistent and writable by
  `RNS_UID`.
- **tcp_peer mode**: the `rns-bridge-home:/home/bridge` named volume holds both the identity
  (`/home/bridge/lxmf-storage`) and the bridge's own RNS state (`/home/bridge/.reticulum`).
  Docker seeds a new named volume from the image, so ownership is already right. For a bind
  mount instead, `chown -R 100:101` the host directory first (the image's `bridge` user).
- **Helm**: both modes keep it under `reticulum-bridge/` on the chart's data volume.

Back up that directory if you want to keep the address when moving hosts.

## Display name and announces

Each Reticulum source has one LXMF identity. Its **Configuration** page (every mode;
own mode adds the RNode radio settings below it) has an **LXMF Identity** section:

![LXMF Identity section of the Reticulum Configuration page](/images/features/6011-reticulum-name-announce.png)

- **Destination hash**: the address peers use to message this source. Shown while the
  source is connected.
- **Display name**: the name Sideband, NomadNet and other LXMF clients show for this
  source. Up to 64 characters; leading and trailing spaces are trimmed. Leave it empty to
  stay anonymous. MeshMonitor stores the name with the source, so it survives restarts,
  and you can save it while the source is disconnected. On every connect MeshMonitor
  hands the name to the bridge *before* the on-connect announce, so the first announce
  already carries it. Saving the name does not announce; press **Announce now** to send it.
- **Announce now**: sends one announce. Once per minute per source at most, counted from
  the last announce of any kind (on-connect, manual or periodic). The server enforces the
  limit; the button shows the seconds left.
- **Periodic announce**: off by default. Pick an interval from 1 to 24 hours to have
  MeshMonitor announce on a timer. MeshMonitor stores the time of the last announce, so a
  restart or a settings save never sends an announce by itself, and the timer counts from
  the last announce rather than starting over. An announce at connect pushes the next
  periodic one back by a full interval.

All three need **Configuration: write** on the source (**Configuration: read** to view
the section). Users without it see the values but cannot change them.

::: warning Airtime
An LXMF announce is about 170 bytes with a name. It goes out on every interface the
bridge has, an RNode LoRa interface included, and transport nodes pass it on. RNS caps
announce traffic at 2% of each interface's bandwidth, but on a slow LoRa link that is
still shared airtime. Keep the periodic interval long, and leave it off if peers
already know this source.
:::

## Destinations and conversations

The **Destinations** view lists every destination this source has heard announce.

- **Filter by type**: the **All types** menu in the toolbar lists each type seen on this
  network as its full `app.aspects` name (`lxmf.delivery`, `lxmf.propagation`,
  `nomadnetwork.node`, and so on), with a count. Tick one or more to show only those
  types. Destinations without an app name sit under **Unknown**. The filter combines with
  the search box, favorites stay first, and **Clear filters** resets both. MeshMonitor
  remembers the selection per source in this browser.
- **Start a conversation**: on an `lxmf.delivery` row, click the message button or
  double-click the row. MeshMonitor opens **Messages** with that peer, even before any
  message exists. Other types (NomadNet nodes, propagation nodes) have no message action,
  since an LXMF message to them is not delivered.

In **Messages**, the **+** button next to **Conversations** opens a picker. Search
`lxmf.delivery` destinations by name or hash, or paste any 32-character hex destination
hash, including one this source has never heard.

A peer this source has never heard is a **destination unknown**: the bridge has no
identity for it. On the first send the bridge asks the network for a path and waits a
few seconds. If no path arrives, the send fails and the conversation shows **Destination
unknown, waiting for a path**. Try again once the peer announces. Each send is one
message you started; nothing retries on its own.

The message button, double-click and picker need **Messages: write** on the source.

### Remove or delete a conversation

Hover a conversation in **Messages** (or tab to it) and click the trash icon. On a touch
screen the icon is always shown. A dialog offers two choices:

![Remove or delete a Reticulum conversation](/images/features/6741-reticulum-remove-conversation-dialog.png)

- **Remove from list** hides the conversation and keeps its messages. It comes back,
  with its full history, as soon as a new message arrives from that peer or you send it
  one. To reopen it sooner, start it again from the **+** picker.
- **Delete history** permanently deletes every stored message with that peer on this
  source. The button shows how many messages go. This cannot be undone.

Both choices apply to the source, so every user who can read its messages sees the
change. Neither sends anything over Reticulum, and both work while the bridge is
disconnected. The trash icon shows only to signed-in users with **Messages: write** on
the source, and each delete is written to the audit log.

### Block a destination

Blocking stops a destination from filling your Messages, for example an automated sender
that keeps bringing back a conversation you deleted. MeshMonitor drops each new message
from a blocked destination as it arrives: it is not stored, not shown, and sends no
notification, event or automation trigger.

Block from any of these places. Each asks you to confirm first:

- **Messages**: the block icon beside the trash icon on a conversation, or **Block** in
  the header of the open conversation.
- **Destinations**: the block icon on an `lxmf.delivery` row.

![Block a Reticulum destination](/images/features/6743-reticulum-block-dialog.png)

- **Block** drops future messages and removes the conversation from the list. The
  messages already stored stay, and reappear if you unblock.
- **Block and delete history** also permanently deletes the stored messages, like
  **Delete history** above.

To unblock, open the source's **Settings** tab. **Blocked destinations** lists each one
with the time it was blocked and an **Unblock** button. A blocked row in **Destinations**
also turns red; click its icon to unblock. Messages sent while a destination was blocked
are gone; unblocking does not bring them back.

![Blocked destinations in Reticulum settings](/images/features/6743-reticulum-blocked-list.png)

The blocklist belongs to the source and applies to every user of it. Blocking and
unblocking need a signed-in user with **Messages: write** on the source, send nothing
over Reticulum, work while the bridge is disconnected, and are written to the audit log.

::: info Identity changes
A block matches the sender's destination hash. A sender who makes a new identity gets a
new hash and is not blocked.
:::

## Kubernetes (Helm)

The chart gates an optional second container in the MeshMonitor pod behind
`reticulum.enabled` (default `false`, a default install renders identically with or
without this feature present in the chart). Add to your `custom-values.yaml`:

```yaml
reticulum:
  enabled: true
  image: "ghcr.io/yeraze/meshmonitor-rns-bridge:latest"
  mode: "attach"                  # attach | tcp_peer
  configDir: "/root/.reticulum"   # host path to the RNS config dir (attach mode)
  token: "changeme"               # REQUIRED when enabled — shared secret (BRIDGE_TOKEN)
  bind: "127.0.0.1:8765"          # bridge's own WebSocket listen address
```

```bash
helm upgrade --install meshmonitor ./helm/meshmonitor -f custom-values.yaml
```

Notes specific to the Kubernetes deployment:

- **`attach` mode sets `hostNetwork: true` on the whole pod**, not just the bridge
  container, Kubernetes has no per-container network-namespace setting, and the shared-
  instance RPC socket the bridge attaches to only listens on `127.0.0.1`. This means the
  main MeshMonitor container is on host networking too when Reticulum attach mode is
  enabled. If that's undesirable, use `tcp_peer` mode instead (no `hostNetwork` needed) or
  run the bridge as a separate Deployment/DaemonSet outside this chart.
- **`configDir` is mounted read-write, and the bridge must run as its owner.** RNS writes
  into `<configdir>/storage`, and the bridge image's own user cannot write a directory owned
  by someone else. Set `reticulum.securityContext.runAsUser` / `runAsGroup` to the owner of
  `configDir` (`0` for the default `/root/.reticulum`).
- **`configDir` is a `hostPath` mount**, so the node the pod schedules onto must actually
  have that path, pin the pod there with a `nodeSelector`/`affinity` (both exposed by the
  chart) if your cluster has more than one node.
- **The LXMF identity is kept on the chart's data volume**, under `reticulum-bridge/`, in both
  modes (tcp_peer also keeps its standalone RNS state there). With `persistence.enabled: false`
  that volume is an `emptyDir`, so the source's LXMF address changes whenever the pod is
  recreated.
- `token` is set directly in `values.yaml` for a quick start. For anything beyond local
  testing, prefer a Kubernetes `Secret` and reference it via `extraEnv`'s `valueFrom` on
  your own values overlay instead of committing the token in plaintext.
- See the [Helm chart README](https://github.com/Yeraze/meshmonitor/blob/main/helm/README.md)
  and [Kubernetes/Helm Guide](/deployment/HELM_GUIDE) for the rest of the chart (ingress,
  persistence, resource limits, etc.), the `reticulum` block composes with all of it.

## Troubleshooting `rpc_key` / `RPC_AUTH_FAILED`

The single most likely misconfiguration in **attach** mode. Two RNS instances must agree on
an `rpc_key` to exchange interface stats, path-table, and signal data over the shared-
instance RPC channel. By default this key is *derived from the config directory's transport
identity*, which means:

- **If the bridge is pointed at the *same* config directory as your `rnsd`**, the setup
  both the Compose overlay and the Helm `configDir` above use by default (bind-mounting
  `~/.reticulum` / hostPath-mounting it), the keys match automatically. No action
  needed.
- **If you deliberately keep the bridge on a *separate* config directory** from `rnsd` (e.g.
  you don't want to share your main config dir, or the bridge and `rnsd` run on different
  hosts), you must set an explicit, matching `rpc_key` in **both** config files, under
  `[reticulum]`:

  ```ini
  [reticulum]
    rpc_key = <same 64-char hex string in both configs>
  ```

  There is no bridge-side environment variable for this, it is an RNS config-file setting,
  not a bridge setting, because it has to match on both sides of the RPC channel. Mounting
  nothing extra is required beyond each side's own config file carrying the matching key.

**What you'll observe when this is wrong:** the initial attach itself *succeeds*, no error
on connect, because packet forwarding only depends on the interface access-control (`ifac`)
key, not `rpc_key`. The mismatch only surfaces on the *first* interface-stats poll, which
opens a separate authenticated RPC channel and fails with `RPC_AUTH_FAILED`. If MeshMonitor's
Reticulum Info view shows the bridge attached but interface/destination data never appears,
check this first.

See [`bridge/README.md`](https://github.com/Yeraze/meshmonitor/blob/main/bridge/README.md#troubleshooting-rpc_key--rpc_auth_failed)
for the complete failure-code reference (`CONFIGDIR_UNREADABLE`, `NO_SHARED_INSTANCE`,
`TCP_PEER_UNREACHABLE`, `PROTOCOL_VERSION_MISMATCH`, `AUTH_FAILED`, and more).

## Image publishing

`meshmonitor-rns-bridge` is built and pushed to `ghcr.io/yeraze/meshmonitor-rns-bridge` for
`linux/amd64` and `linux/arm64` by the `publish` job in
[`.github/workflows/reticulum-bridge.yml`](https://github.com/Yeraze/meshmonitor/blob/main/.github/workflows/reticulum-bridge.yml),
triggered on a published GitHub release or a manual `workflow_dispatch`. It runs after
and depends on, the bridge's pytest suite passing, so a broken bridge is never published.
`:latest` only moves on a stable (non-prerelease) release, matching the main image's
tagging convention.
