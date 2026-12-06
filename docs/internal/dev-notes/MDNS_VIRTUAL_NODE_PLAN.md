# Plan — Issue #6010: Announce Virtual Nodes over mDNS

> STATUS: Parts 1 to 4 implemented on `feat/6010-mdns-virtual-node`. Manual test matrix (real hardware, phone apps, Windows, macOS, LXC) still open. MeshCore follow-up: #6736. Decisions settled 2026-12-06, against `main` at 4.18.3-rc1 (fe7652c). Part 1 is covered by unit tests and a live-socket smoke test; it has not been run on real hardware or against the phone apps.

## Goal

Official Meshtastic apps list a MeshMonitor Virtual Node under "network devices" without the user typing a host and port.

Four pieces:

1. **In-process announcer** in the Node server, for Meshtastic Virtual Nodes. Covers every deployment where the server sits on the LAN.
2. **Avahi file generator** in the app, for bridged Docker, where the server cannot announce for itself.
3. **Helm chart value** for host networking.
4. **Website help and FAQ** for every configuration.

## Decisions

| Question | Decision |
|---|---|
| Default when admin commands are allowed | Announcing defaults to **off** on those sources. It defaults to on everywhere else. |
| Label | Suffix **`(MM Virtual Node)`** on the service name and on the name shown in the apps. |
| MeshCore | **Out of scope.** No support found in the official app. See "Not in scope". |
| Generator home | In the app, with a small generic version in the website configurator. |

## What was verified

| Fact | Source |
|---|---|
| Android uses the advertised port; appends `:port` when it is not 4403 | `NetworkRepository.toAddressString()` in Meshtastic-Android |
| Android treats TXT `shortname` and `id` as optional; shows `shortname_id`; matches the entry to a node by `id` | `TcpDiscoveryHelpers.kt` |
| iOS resolves host and port from the service; `shortname` and `id` optional | `TCPTransport.swift` in Meshtastic-Apple |
| Firmware radios announce `_meshtastic._tcp` on 4403 with TXT `shortname`, `id`, `pio_env` | meshtastic-sdk PR #223 |
| MeshCore `dev` firmware announces `_meshcore._tcp` on the companion TCP port with TXT `node-name`, `firmware-version`, `protocol-version`, `build-date`, `build-time`; only two Heltec V4 builds set the flag | `examples/companion_radio/main.cpp`, `variants/heltec_v4/platformio.ini` at 0834fc6 |
| Official MeshCore app changelog has no mDNS or network-discovery entry through v1.52.0 and its "In Development" list | app.meshcore.nz changelog |
| The v1.52.0 web build of the official MeshCore app contains its WiFi connect screen but no `_meshcore`, `mdns`, `bonjour`, `zeroconf` or `.local` string | `main.dart.js` (9.9 MB) from app.meshcore.nz, searched 2026-12-06 |
| `@homebridge/ciao` 1.4.2 is pure JS, MIT, published within the last week | npm registry |
| The Helm chart sets `hostNetwork` only for Reticulum attach mode | `helm/meshmonitor/templates/deployment.yaml` |

## Coverage

| Deployment | Path | Expected result |
|---|---|---|
| Windows exe (Tauri) | Announcer, automatic | Works. Firewall prompt for UDP 5353 likely. |
| macOS dmg (arm64, x64) | Announcer, automatic | Should work. Local Network permission prompt needs a real test. |
| Proxmox LXC | Announcer, automatic | Works. |
| Bare metal (systemd) | Announcer, automatic | Works. |
| Docker, `network_mode: host` or macvlan, Linux | Announcer, opt-in | Works. |
| Helm with `hostNetwork: true` | Announcer, opt-in | Works. |
| Docker bridge, Linux host | Generated Avahi file | Works where the host runs Avahi. |
| Docker Desktop, macOS | Generated `dns-sd` command (stretch) | Unverified. |
| Docker Desktop, Windows | None | Manual entry. |
| Kubernetes, default CNI | None | Manual entry, or a LoadBalancer IP. |

## Part 1 — In-process announcer

### Library

`@homebridge/ciao` as a runtime dependency. No native code, so the armv7 and musl images and the desktop sidecar bundle are unaffected. It must be in `dependencies` or `npm run check:imports` fails.

### New module: `src/server/services/mdnsAnnouncer.ts`

One responder per process, created on first use.

```ts
interface AnnounceRequest {
  key: string;                 // `${sourceId}:${protocol}`
  type: 'meshtastic';             // a union, so another protocol can be added later
  name: string;                // service instance name
  port: number;
  txt: Record<string, string>;
}

announce(req: AnnounceRequest): Promise<void>
updateTxt(key: string, txt: Record<string, string>): Promise<void>
withdraw(key: string): Promise<void>
withdrawAll(): Promise<void>   // called from gracefulShutdown
getState(key: string): MdnsState
```

`MdnsState` is `{ state: 'announced' | 'off' | 'unavailable', reason?: string, serviceName?: string }`.

Rules:

- Never throw into the caller. A failed announce logs a warning and sets `unavailable`; the Virtual Node keeps running.
- The responder factory is injectable so tests never open a socket.
- Fixed responder hostname, `meshmonitor-<8 hex of install id>`, so it cannot collide with the host's own `.local` name when Avahi or mDNSResponder is also running.
- Name conflicts are left to ciao, which renames; the final name is stored in `serviceName`.
- `announce()` for an unchanged request is a no-op.

### Naming: `src/utils/mdnsNames.ts`

Shared by the announcer and the generator so both produce the same strings.

```ts
export const MM_VN_SUFFIX = ' (MM Virtual Node)';
buildInstanceName(sourceName: string): string   // `${sourceName}${MM_VN_SUFFIX}`
buildDisplayName(baseName: string): string      // `${baseName}${MM_VN_SUFFIX}`
```

A DNS-SD instance name is limited to 63 bytes of UTF-8. Truncate the base name on a character boundary, never the suffix.

### When it runs: process level

New env var `MDNS_ANNOUNCE=auto|true|false`, default `auto`, parsed in `src/server/config/environment.ts` and logged with the other startup values.

`auto` uses the existing `detectDeploymentMethod()` in `src/server/utils/deployment.ts`:

| Detected | `auto` means |
|---|---|
| `manual` (bare metal, desktop) | on |
| `lxc` | on |
| `docker` | off |
| `kubernetes` | off |

In a container it is off because the server would announce a bridge address nobody can reach. Host-network and macvlan users set `MDNS_ANNOUNCE=true`. When it is off for this reason, log one info line that names the env var and the generator in Part 2.

Optional `MDNS_INTERFACE` passes an interface name or address to ciao for multi-homed hosts. `BIND_ADDRESS` is not used as a fallback: it pins only the web UI, while the Virtual Node listens on every interface (review, 2026-12-06).

### When it runs: per source

Add `announce?: boolean` to `virtualNode` in `sources.config`. No migration.

Effective value, in one shared helper `isVirtualNodeAnnounceEnabled(vn)`:

| Stored `announce` | `allowAdminCommands` | Result |
|---|---|---|
| `true` | any | on |
| `false` | any | off |
| absent | off | on |
| absent | on | **off** |

UI behavior in the source edit form (`src/pages/DashboardPage.tsx`), on `meshtastic_tcp` sources only:

- A toggle, "Announce on the local network", under the port field.
- With no stored value it shows the effective value. Turning on **Allow admin commands** flips it off in the form; the user can turn it back on.
- When it is on together with admin commands, show a warning beside it: anyone on the network can find this port, and it has no login.
- Saving always stores an explicit `true` or `false`.

Other touch points:

- `VirtualNodeConfig` in `src/server/virtualNodeServer.ts`
- `validateVirtualNodeConfig()` in `src/server/routes/sourceRoutes.ts` (boolean check; reject `announce` on a MeshCore source)
- allowlist entry in `src/server/utils/sourceConfigRedaction.ts` (Meshtastic source config)
- locale strings in `public/locales/*.json`
- the first-boot env var `ENABLE_VIRTUAL_NODE` leaves `announce` absent, so that source announces where the process allows it; admin commands are always off on that path

### Meshtastic

Hooks in `src/server/meshtasticManager.ts`:

- After `virtualNodeServer.start()` resolves (manager start path near line 1466 and `reconfigureVirtualNode()` near line 1714): `announce()`.
- Before every `virtualNodeServer.stop()`: `withdraw()`.
- A listen error (`EADDRINUSE`) never reaches `announce()`, because `start()` rejects first.
- When `localNodeInfo` is first set or the node identity changes: `updateTxt()`.
- On source rename: withdraw and announce again with the new name.

Service record:

| Field | Value |
|---|---|
| Type | `_meshtastic._tcp` |
| Instance name | `<source name> (MM Virtual Node)` |
| Port | the source's Virtual Node port |
| TXT `shortname` | `<radio short name> (MM Virtual Node)`; `<source name> (MM Virtual Node)` until the radio's identity is known |
| TXT `id` | physical node id, `!xxxxxxxx`, once known; omitted before that |
| TXT `via` | `meshmonitor` |

`id` is the real node id so the apps attach the entry to the right node database. The suffix on `shortname` keeps a WiFi radio and its Virtual Node distinguishable when both appear in the app's list. Android will show it as `<short> (MM Virtual Node)_<id>`.

### Shutdown

In `src/server/server.ts`, `gracefulShutdown()` calls `withdrawAll()` so goodbye packets go out before exit.

### Status API

Extend each entry of `GET /api/virtual-node/status` (`src/server/routes/statusRoutes.ts`) with `mdns: MdnsState`. The UI uses it to show "Announced as …" or to offer the generator; the `container` reason is what tells it the install is under Docker or Kubernetes. No top-level deployment field: that response is also sent to signed-in users who can read no source, and it should tell them nothing. Check the new field names against `PUBLIC_INSTANCE_FIELD_CATALOGUE`; the endpoint needs a login today, but the sentinel audit will fail on an unlisted name-bearing field.

The Virtual Node block in `src/components/InfoTab.tsx` shows the announce state in one line. MeshCore entries report `mdns: { state: 'off' }`.

## Part 2 — Avahi file generator (Docker bridge)

Chosen home: **in the app**. It already knows every source name, Virtual Node port and node id, and it can tell from `mdns.state` and its reason when the file is needed. The website cannot know any of that.

### Pure generator: `src/utils/avahiServiceFile.ts`

```ts
buildAvahiServiceFile(input: {
  type: 'meshtastic';             // a union, so another protocol can be added later
  name: string;
  port: number;          // HOST port, not container port
  txt: Record<string, string>;
}): { filename: string; xml: string }
```

- XML-escapes the name and TXT values.
- Filename `meshmonitor-<slug>.service`.
- Header comment with the source name and generation date.
- One file per Virtual Node. An Avahi service file holds a single service group with a single name.
- Names come from `mdnsNames.ts`, so the file matches what the announcer would have sent.

Example output:

```xml
<?xml version="1.0" standalone='no'?>
<!DOCTYPE service-group SYSTEM "avahi-service.dtd">
<!-- MeshMonitor Virtual Node: Home Base. Regenerate if the name or port changes. -->
<service-group>
  <name>Home Base (MM Virtual Node)</name>
  <service>
    <type>_meshtastic._tcp</type>
    <port>4404</port>
    <txt-record>shortname=BASE (MM Virtual Node)</txt-record>
    <txt-record>id=!a1b2c3d4</txt-record>
    <txt-record>via=meshmonitor</txt-record>
  </service>
</service-group>
```

### UI: "Local network discovery" panel

Shown in the Virtual Node section of the source edit form, when the Virtual Node is enabled, the per-source toggle is on, and `mdns.state` is not `announced`.

Contents:

- One sentence on why the container cannot announce for itself.
- **Host port** field, prefilled with the Virtual Node port. Users who map `4405:4404` change it.
- **Download file** button.
- **Copy install command** button: a `sudo tee /etc/avahi/services/<filename>` heredoc. Avahi picks up new files without a restart.
- A check command: `avahi-browse -rt _meshtastic._tcp`.
- A note that the file is static: renaming the source, changing the port, or turning the Virtual Node off means regenerating or deleting it.
- The same admin-commands warning as the toggle.
- A link to the help page in Part 4.

New component with its own CSS module, `UiIcon` for icons, strings in the locale files. Generation happens in the browser; no new endpoint.

### Website configurator

`docs/.vitepress/theme/DockerComposeConfigurator.vue` already has "Plan to use Virtual Node" and a host-port field. When that box is ticked, add a collapsed "Make it discoverable" block with two choices:

- **Host networking:** rewrites the generated compose file with `network_mode: host`, drops the `ports:` list and adds `MDNS_ANNOUNCE=true`.
- **Keep bridge networking:** emits a generic Avahi file (`MeshMonitor (MM Virtual Node)`, no `id`) and points to the in-app panel for an exact one.

The generic file is built from a copy of the template only if the Vue component cannot import `avahiServiceFile.ts`; prefer the import.

### Stretch: macOS Docker Desktop

Docker Desktop publishes ports on the Mac, and macOS ships `dns-sd`. The panel could offer:

```
dns-sd -R "Home Base (MM Virtual Node)" _meshtastic._tcp local 4404 id=!a1b2c3d4
```

This only lives while the command runs, so a real solution needs a launchd plist. Unverified; build it only if someone asks.

## Part 3 — Helm chart

Add `hostNetwork: false` to `helm/meshmonitor/values.yaml`. In `templates/deployment.yaml`, set `hostNetwork: true` when either the new value or Reticulum attach mode asks for it, and set `dnsPolicy: ClusterFirstWithHostNet` alongside so in-cluster names still resolve. Users add `MDNS_ANNOUNCE=true` through `extraEnv`. Document that host networking exposes every listening port of the pod on the node.

## Part 4 — Website help and FAQ

All text below is draft copy. Check every step against the shipped build before publishing.

### 4a. New section in `docs/configuration/virtual-node.md`: "Network discovery"

Placed after "Enabling Virtual Node on a Source". Add a sidebar anchor in `docs/.vitepress/config.mts` only if the page gets a sub-list.

> ## Network discovery
>
> MeshMonitor can announce each Virtual Node on your local network, so the Meshtastic app lists it under network devices and you don't type an address. The entry is named after your source with **(MM Virtual Node)** on the end. This applies to Meshtastic Virtual Nodes; a MeshCore Virtual Node is not announced.
>
> Two things must be true:
>
> 1. **Announce on the local network** is on for the source (Dashboard → Edit Source → Virtual Node). It is on by default, except on a source with **Allow admin commands** turned on. There it starts off, because the Virtual Node port has no login and announcing makes it easy to find.
> 2. MeshMonitor can reach your network's multicast traffic. That depends on how you run it:
>
> | How you run MeshMonitor | What to do |
> |---|---|
> | Desktop app, Windows | Nothing. Allow the firewall prompt the first time. |
> | Desktop app, macOS | Nothing. Allow **Local Network** access when asked. |
> | Proxmox LXC | Nothing. |
> | Bare metal | Nothing. |
> | Docker on Linux, bridge network (the default) | Install a small file on the host. See below. |
> | Docker on Linux, host or macvlan network | Set `MDNS_ANNOUNCE=true`. |
> | Kubernetes (Helm) | Set `hostNetwork: true` and `MDNS_ANNOUNCE=true`. |
> | Docker Desktop on Windows or macOS | Not available. Enter the address by hand. |
>
> ### Desktop app (Windows)
>
> Discovery is on as soon as a Virtual Node is enabled. Windows may ask whether to let MeshMonitor through the firewall; choose **Allow** for private networks. If you dismissed it, open **Windows Security → Firewall & network protection → Allow an app through firewall** and tick MeshMonitor for **Private**.
>
> ### Desktop app (macOS)
>
> Discovery is on as soon as a Virtual Node is enabled. macOS asks once for permission to find devices on your local network. If you declined, turn it on under **System Settings → Privacy & Security → Local Network**.
>
> ### Proxmox LXC and bare metal
>
> Nothing to set. To turn discovery off for the whole install, add `MDNS_ANNOUNCE=false` to `/etc/meshmonitor/meshmonitor.env` (LXC) or your own env file, then `systemctl restart meshmonitor`.
>
> ### Docker on Linux: bridge network
>
> A container on Docker's bridge network cannot send announcements to your LAN, so the Docker host does it instead. The host needs Avahi (`sudo apt install avahi-daemon` on Debian and Ubuntu).
>
> 1. Open **Dashboard → Edit Source → Virtual Node**.
> 2. In **Local network discovery**, check **Host port**. Change it if your compose file maps a different host port, for example `4405:4404`.
> 3. Click **Copy install command** and run it on the Docker host, or click **Download file** and copy the file to `/etc/avahi/services/`.
> 4. Check it: `avahi-browse -rt _meshtastic._tcp`.
>
> The file does not update itself. If you rename the source, change the port or turn the Virtual Node off, generate it again or delete it.
>
> ### Docker on Linux: host network
>
> ```yaml
> services:
>   meshmonitor:
>     network_mode: host
>     # remove the ports: section; it has no effect with host networking
>     environment:
>       - MDNS_ANNOUNCE=true
>       - ALLOWED_ORIGINS=http://<host-ip>:3001
> ```
>
> With host networking the web UI is on port 3001, not 8080, unless you set `PORT`.
>
> ### Docker on Linux: macvlan
>
> Give the container its own LAN address with a macvlan network and set `MDNS_ANNOUNCE=true`. No file on the host is needed.
>
> ### Kubernetes (Helm)
>
> ```yaml
> hostNetwork: true
> extraEnv:
>   - name: MDNS_ANNOUNCE
>     value: "true"
> ```
>
> Host networking exposes every port the pod listens on at the node's address. Without it, enter the Virtual Node's LoadBalancer or NodePort address by hand.
>
> ### Docker Desktop (Windows, macOS)
>
> Docker Desktop runs containers in a virtual machine that your LAN's discovery traffic does not reach. Enter the address by hand, or run the [desktop app](/configuration/desktop) instead.
>
> ### Settings
>
> | Variable | Default | Meaning |
> |---|---|---|
> | `MDNS_ANNOUNCE` | `auto` | `auto` announces everywhere except inside Docker and Kubernetes. `true` and `false` force it. |
> | `MDNS_INTERFACE` | unset | Announce on one interface only (name or address). |
>
> ### It doesn't show up in the app
>
> - The phone must be on the same network and VLAN as MeshMonitor. Discovery does not cross routers or most VPNs.
> - Guest Wi-Fi and access points with client isolation block it.
> - In the Android app, turn on **Scan for network devices** on the Network tab.
> - On iPhone, the Meshtastic app needs **Local Network** permission.
> - On the MeshMonitor side, the Virtual Node section shows whether the source is announced, and why not.

### 4b. New entries in `docs/faq.md`, under "Connecting to radios", after "What does the Virtual Node do?"

Matching the page's style: short answer, link to the detail.

> ### Can the Meshtastic app find my Virtual Node by itself?
>
> Yes. MeshMonitor announces each Virtual Node on your local network, and the app lists it as your source name followed by **(MM Virtual Node)**. The desktop app, LXC and bare-metal installs do this with no setup. Docker needs one extra step. See [Network discovery](/configuration/virtual-node#network-discovery).
>
> ### My Virtual Node doesn't show up in the app's network list
>
> Check that **Announce on the local network** is on for the source; it starts off on a source that allows admin commands. Under Docker's default bridge network, install the file from **Edit Source → Virtual Node → Local network discovery** on the Docker host. The phone must be on the same network and VLAN, and not on guest Wi-Fi. See [It doesn't show up in the app](/configuration/virtual-node#it-doesn-t-show-up-in-the-app).
>
> ### How do I turn on Virtual Node discovery in Docker?
>
> Three ways. Keep the default network and install a small Avahi file on the host, which the app generates for you. Or switch the container to `network_mode: host` and set `MDNS_ANNOUNCE=true`. Or give it a macvlan address and set `MDNS_ANNOUNCE=true`. Docker Desktop on Windows and macOS cannot do it. See [Network discovery](/configuration/virtual-node#docker-on-linux-bridge-network).
>
> ### I see my radio twice in the Meshtastic app
>
> A radio on WiFi announces itself, and MeshMonitor announces the Virtual Node for it. Pick the one ending in **(MM Virtual Node)** so the phone shares the radio through MeshMonitor and leaves the radio's one TCP slot free.
>
> ### How do I stop MeshMonitor announcing itself on my network?
>
> For one source, turn off **Announce on the local network** in its Virtual Node settings. For the whole install, set `MDNS_ANNOUNCE=false`. If you installed an Avahi file on a Docker host, delete it from `/etc/avahi/services/`.
>
> ### Does the MeshCore app find the Virtual Node too?
>
> No. The MeshCore app does not search the network for devices, so enter MeshMonitor's address and the Virtual Node port (5000 by default) by hand. See [MeshCore Virtual Node](/configuration/virtual-node#meshcore-virtual-node).

### 4c. Other pages

- `docs/configuration/index.md`: `MDNS_ANNOUNCE` and `MDNS_INTERFACE` in the env var table.
- `docs/configuration/desktop.md`, "Virtual Node Server": one paragraph and a link; replace "add a new TCP connection pointing to your computer's IP address" with "pick the entry ending in (MM Virtual Node), or add the address by hand".
- `docs/deployment/PROXMOX_LXC_GUIDE.md`, `DEPLOYMENT_GUIDE.md`, `HELM_GUIDE.md`: one paragraph each, linking to 4a.
- The MeshCore section of `virtual-node.md`: one sentence saying discovery is Meshtastic-only and the address is entered by hand.
- `docs/configuration/serial-bridge.md`: a line noting the bridge and the Virtual Node both announce, and which to pick.
- `docs/configurator.md`: a sentence on the new "Make it discoverable" block.
- `docker-compose.yml`: a commented `MDNS_ANNOUNCE` line with a pointer to 4a.
- `helm/README.md`: the `hostNetwork` value.
- Release notes: the feature, the default-off rule, and that MeshCore is not covered.

## Not in scope: MeshCore

MeshCore Virtual Nodes are not announced. Dropped 2026-12-06 because nothing on the client side would use it:

- The official app's changelog, through v1.52.0 and its unreleased list, has no discovery entry.
- The app's v1.52.0 web build has the WiFi connect screen but no mDNS-related string. A phone-only code path that the web build leaves out cannot be ruled out, so this is strong evidence, not proof.
- On the firmware side, announcing exists only on the `dev` branch, behind a flag two Heltec V4 builds set.

The announcer takes a service type per request, so adding `_meshcore._tcp` later is a second registration in `meshcoreManager.ts` plus the TXT keys `node-name`, `firmware-version` and `protocol-version`. Revisit when an official app release lists network discovery.

## Mesh impact checklist

1. **Airtime:** none. mDNS is LAN multicast; no packet goes to a radio.
2. **Spam:** none on the mesh. On the LAN, ciao follows the RFC's probe and announce limits, and an unchanged `announce()` is a no-op, so a reconfigure loop cannot churn announcements.
3. **Timers reset on save:** none. There is no scheduler; state follows the Virtual Node server's own lifecycle.

## Desktop notes

- **Windows:** the bundled `node.exe` opening UDP 5353 is likely to raise a Windows Firewall prompt. If testers find it confusing, add a firewall rule in the NSIS installer.
- **macOS:** `Info.plist` already carries `NSLocalNetworkUsageDescription`, but its text only mentions connecting to a node. Reword it to cover announcing. Confirm on macOS 15+ that the permission prompt is attributed to MeshMonitor and not to the bare `node` sidecar, and that a denied permission ends in `unavailable`, not a crash.
- No new native binaries, so the signing step in `desktop-release.yml` needs no change.

## Tests

- `mdnsAnnouncer.test.ts`: announce, idempotent re-announce, updateTxt, withdraw, withdrawAll, responder failure sets `unavailable` without throwing.
- `mdnsNames.test.ts`: suffix, 63-byte truncation on a multi-byte name.
- `isVirtualNodeAnnounceEnabled`: the four-row table.
- Env and deployment matrix: `auto` × four deployment methods, plus explicit `true` and `false`.
- `meshtasticManager.virtualNode` tests: announce after listen, no announce on listen error, withdraw on stop and on reconfigure, TXT update when identity arrives.
- `avahiServiceFile.test.ts`: escaping of `&`, `<`, quotes; slug rules; host port override.
- `validateVirtualNodeConfig`: rejects a non-boolean `announce`.
- Component tests: toggle flips off when admin commands are turned on; no toggle on a MeshCore source; panel shown only when not announced; download and copy produce the same XML.
- Helm: template renders `hostNetwork` and `dnsPolicy` for the new value and for Reticulum attach mode.

## Manual test matrix

Check each with `avahi-browse -rt _meshtastic._tcp` or `dns-sd -B _meshtastic._tcp`, then with the Android and iOS Meshtastic apps.

- [ ] Windows exe
- [ ] macOS dmg, arm64
- [ ] macOS dmg, x64
- [ ] Proxmox LXC
- [ ] Bare metal with Avahi already running on the host
- [ ] Docker, host network, `MDNS_ANNOUNCE=true`
- [ ] Docker bridge with the generated file
- [ ] Docker bridge with a remapped host port
- [ ] Helm with `hostNetwork`
- [ ] Two sources on one host, different ports
- [ ] Source renamed while announced
- [ ] WiFi radio and its Virtual Node both visible in the app list
- [ ] Source with admin commands: not announced until the toggle is turned on
- [ ] MeshCore source with a Virtual Node: nothing announced, no toggle shown
- [ ] Every step in 4a followed literally on its platform

## Pull requests

1. **Announcer.** Module, naming helper, env var, per-source toggle with the default-off rule, Meshtastic hooks, status field, tests.
2. **Generator.** Pure function, in-app panel, configurator block.
3. **Helm.** `hostNetwork` value and chart docs.
4. **Docs.** Part 4, merged with or straight after the PR that makes each step true.
5. **Desktop polish**, only if the manual matrix turns up firewall or permission problems.

## Open questions

1. `(MM Virtual Node)` is 18 characters. If app lists truncate it badly in testing, fall back to `(MM VN)`.
