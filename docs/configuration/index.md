# Configuration Overview

MeshMonitor is designed to be flexible and adaptable to various deployment scenarios. This section covers all configuration options and deployment strategies.

::: tip Quick Start: Interactive Configurator
**New!** Use our **[Interactive Docker Compose Configurator](/configurator)** to generate a customized `docker-compose.yml` and `.env` file for your specific setup. Just answer a few questions and get a ready-to-deploy configuration!

Supports: TCP/Network, BLE Bridge, Serial Bridge, reverse proxy, Virtual Node, and more.
:::

## Configuration Topics

### [Serial Bridge for USB/Serial Devices](/configuration/serial-bridge)
Connect MeshMonitor to Serial or USB-connected Meshtastic devices using the Serial Bridge. Simple Docker-based TCP-to-Serial gateway with automatic device discovery.

### [BLE Bridge for Bluetooth Devices](/configuration/ble-bridge)
Connect MeshMonitor to Bluetooth Low Energy (BLE) Meshtastic devices using the BLE Bridge. Perfect for portable devices and systems with Bluetooth support.

### [Virtual Node Server](/configuration/virtual-node)
Connect multiple Meshtastic mobile apps simultaneously through MeshMonitor's Virtual Node proxy. Configuration caching, message queuing, and connection stability for 3-5+ concurrent mobile clients. As of 4.11.0, a parallel **MeshCore Virtual Node** lets the MeshCore app connect to a managed MeshCore device over WiFi.

### [Using meshtasticd](/configuration/meshtasticd)
Learn how to configure MeshMonitor to work with `meshtasticd`, the virtual Meshtastic node daemon, perfect for testing and development without physical hardware.

### [SSO Setup](/configuration/sso)
Configure Single Sign-On (SSO) authentication using OpenID Connect (OIDC) for enterprise deployments and centralized identity management.

### [Reverse Proxy](/configuration/reverse-proxy)
Set up NGINX, Apache, or other reverse proxies to handle SSL termination, load balancing, and secure external access to MeshMonitor.

### [HTTP vs HTTPS](/configuration/http-vs-https)
Understand the differences between HTTP and HTTPS deployments, security considerations, and how to configure SSL/TLS certificates.

### [HTTPS with DuckDNS](/configuration/duckdns-https)
Step-by-step guide for adding free DuckDNS dynamic DNS and Let's Encrypt certificates to a self-hosted MeshMonitor deployment.

### [Production Deployment](/configuration/production)
Best practices and recommendations for deploying MeshMonitor in production environments, including high availability and monitoring.

### [Fail2ban Integration](/configuration/fail2ban)
Protect your instance from brute-force attacks using fail2ban. Includes setup guide, AbuseIPDB integration, and advanced configuration options.

### [Push Notifications](/features/notifications)
Configure push notifications for iOS, Android, and desktop browsers. Learn about HTTPS requirements, VAPID keys, and step-by-step setup guides for all platforms.

### [Custom Tile Servers](/configuration/custom-tile-servers)
Configure custom map tile servers for offline operation, custom styling, or organizational branding. Supports both vector (.pbf) and raster (.png) tiles with TileServer GL, nginx caching proxy, or any standard XYZ tile server.

### [Reducing Node Load](/configuration/node-load)
Understand how MeshMonitor communicates with your Meshtastic node and how to tune settings to reduce memory pressure on constrained devices (ESP32, Heltec V3/V4, RAK4631).

### [Updating MeshMonitor](/configuration/updating)
How update notifications work, per-platform update instructions (Docker, LXC, Kubernetes/Helm, bare metal), and an unattended-updates recipe using Watchtower. Replaces the retired Automatic Self-Upgrade sidecar.

## Environment Variables

MeshMonitor can be configured using environment variables. Here are the most important ones:

### Required Variables

None. MeshMonitor boots with no environment variables set and you add your
node(s) in **Dashboard → Sources**.

| Variable | Description | Example |
|----------|-------------|---------|
| `MESHTASTIC_NODE_IP` | Optional. Seeds a Meshtastic TCP source on first boot | `192.168.1.100` |
| `MESHCORE_TCP_HOST` / `MESHCORE_SERIAL_PORT` | Optional. Seeds a MeshCore source on first boot ([details](#meshcore-default-source)) | `192.168.1.60` / `/dev/ttyACM0` |

### Optional Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PORT` | Backend server port | `3001` |
| `SESSION_SECRET` | Secret key for session encryption (REQUIRED in production) | Auto-generated |
| `NODE_ENV` | Environment mode (`development` or `production`) | `development` |
| `DATABASE_PATH` | SQLite database file path | `/data/meshmonitor.db` |
| `TRACEROUTE_HISTORY_LIMIT` | Traceroute history rows to keep per node pair | `50` |
| `BASE_URL` | Base path if serving from subfolder (e.g., `/meshmonitor`). Trailing slashes are stripped, so `/meshmonitor//` works like `/meshmonitor`. | `/` (root) |
| `TZ` | Timezone for log timestamps and scheduled tasks. Automation schedules can use another zone: see [Schedule time zone](/features/global-settings#schedule-time-zone) | `UTC` |
| `PUID` / `PGID` | Docker: uid/gid of the unprivileged `node` user every process runs as. See [Docker Security](/configuration/production#docker-security) | `1000` / `1000` |

### Meshtastic Connection Variables

::: warning 4.0 — bootstrap only
`MESHTASTIC_NODE_IP` and `MESHTASTIC_TCP_PORT` only **bootstrap the first source** on a fresh deployment. They are ignored after first boot. All subsequent source management — adding nodes, changing IPs/ports, switching connection type — happens in **Dashboard → Sources**. See [Multi-Source](/features/multi-source).
:::

::: tip 4.16.1 — set it, or leave it out
Set `MESHTASTIC_NODE_IP` and a "Default" Meshtastic TCP source is created and
connected on first boot. Leave it unset and the "Default" source is still
created, but **disabled**, pointing at the placeholder host `meshtastic.local`.
Nothing is dialled until you edit it with your node's address and enable it, or
delete it and add your own sources.

If you set the [MeshCore first-boot vars](#meshcore-default-source) and leave
`MESHTASTIC_NODE_IP` unset, the disabled placeholder is skipped: the only source
is your MeshCore node.

Earlier versions used `192.168.1.100` as a stand-in when the variable was
missing, created an enabled source pointing at it, and reconnected to that
address forever. MeshCore-only and MQTT-only installs had no way to stop the
resulting log spam, because deleting the source only made the next restart
recreate it. MeshMonitor now connects to a Meshtastic node only when you have
told it about one.
:::

| Variable | Description | Default |
|----------|-------------|---------|
| `MESHTASTIC_NODE_IP` | IP address used to seed the first TCP source on first boot. Unset → the Default source is created disabled (host `meshtastic.local`), or skipped when the MeshCore vars below are set | _unset_ |
| `MESHTASTIC_TCP_PORT` | TCP port used to seed the first TCP source on first boot | `4403` |
| `MESHTASTIC_STALE_CONNECTION_TIMEOUT` | Connection timeout in milliseconds before reconnecting if no data received | `300000` (5 minutes) |
| `MESHTASTIC_CONNECT_TIMEOUT_MS` | Initial TCP connection timeout in milliseconds | `60000` (60 seconds) |
| `MESHTASTIC_RECONNECT_INITIAL_DELAY_MS` | Initial delay before first reconnect attempt (base for exponential backoff) | `60000` (60 seconds) |
| `MESHTASTIC_RECONNECT_MAX_DELAY_MS` | Maximum delay between reconnect attempts (backoff cap) | `60000` (60 seconds) |
| `MESHTASTIC_MODULE_CONFIG_DELAY_MS` | Delay between consecutive module config requests to avoid overwhelming the device | `1000` (1 second) |

### Virtual Node

Virtual Node is a **per source** setting: each `meshtastic_tcp` source owns its own VN endpoint, and you manage it in **Dashboard → Edit Source → Virtual Node**.

For headless installs, two env vars can turn it on for the **Default** source when that source is first created:

| Variable | Description | Default |
|----------|-------------|---------|
| `ENABLE_VIRTUAL_NODE` | `true` / `1` / `yes` adds a Virtual Node to the Default source on first boot. Needs `MESHTASTIC_NODE_IP` | _unset_ (off) |
| `VIRTUAL_NODE_PORT` | Port for that Virtual Node, `1`–`65535`. Does nothing without `ENABLE_VIRTUAL_NODE`. An invalid value logs a warning and both vars are ignored | `4404` |

::: warning First boot only
These vars apply **once**, when the Default source is created. After that the source's saved config owns the Virtual Node settings, and later restarts never change them, even if you change or remove the vars. Change it in the UI from then on.
:::

Admin commands stay **off**: there is no env var for them (`VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS` was removed in 4.0 and is not coming back). The Virtual Node port has no login, so anyone who can reach it could reconfigure your node. Turn that on in the UI only if you trust every client that can reach the port.

These two apply on every start. They control whether MeshMonitor announces Meshtastic Virtual Nodes on the local network so the Meshtastic app can find them (see [Network discovery](/configuration/virtual-node#network-discovery)):

| Variable | Description | Default |
|----------|-------------|---------|
| `MDNS_ANNOUNCE` | `auto` announces everywhere except inside Docker and Kubernetes, where the default network can't reach your LAN. `true` / `1` / `yes` / `on` and `false` / `0` / `no` / `off` force it. Any other value logs a warning and acts as `auto`. Each source also has its own **Announce on the local network** switch | `auto` |
| `MDNS_INTERFACE` | Announce on one interface only, by name (`eth0`) or address. Unset, every interface. `BIND_ADDRESS` does not affect it | _unset_ |

See the [Virtual Node Server guide](/configuration/virtual-node) for details.

### MeshCore Default Source

For a headless MeshCore install, these vars create a **"Default MeshCore"** source on first boot. They are independent of `MESHTASTIC_NODE_IP`: set either, both, or neither.

| Variable | Description | Default |
|----------|-------------|---------|
| `MESHCORE_TCP_HOST` | Host of a MeshCore Companion reachable over TCP. Creates a TCP source | _unset_ |
| `MESHCORE_TCP_PORT` | Its TCP port. WiFi/Ethernet Companion builds listen on `5000` | `5000` |
| `MESHCORE_SERIAL_PORT` | Serial path of a USB-attached device, e.g. `/dev/ttyACM0`. Creates a serial source. Map the device into the container with `devices:` | _unset_ |
| `MESHCORE_BAUD_RATE` | Serial baud rate | `115200` |
| `MESHCORE_DEVICE_TYPE` | `companion` or `repeater`. A Repeater needs `MESHCORE_SERIAL_PORT` (no Repeater over TCP). Anything else logs a warning and uses `companion` | `companion` |
| `MESHCORE_ENABLE_VIRTUAL_NODE` | `true` / `1` / `yes` adds a MeshCore Virtual Node to that source. Companion only | _unset_ (off) |
| `MESHCORE_VIRTUAL_NODE_PORT` | Port for that Virtual Node, `1`–`65535`. Does nothing without `MESHCORE_ENABLE_VIRTUAL_NODE` | `5000` |

- Set `MESHCORE_TCP_HOST` **or** `MESHCORE_SERIAL_PORT`. If you set both, MeshMonitor logs a warning and uses TCP. Set neither and no MeshCore source is created.
- The source is created enabled, with **Auto-connect** on and the same settings the Add Source form would save (Heartbeat 60 s for a Companion, off for a Repeater). It sends nothing over the radio that the same source added in the UI would not.
- The Virtual Node keeps **Allow admin commands**, **Allow PKI export** and **Allow PKI import** off. There are no env vars for them. If its port equals the Meshtastic Virtual Node port, MeshMonitor logs a warning and skips the MeshCore Virtual Node.
- With the MeshCore vars set and `MESHTASTIC_NODE_IP` unset, the disabled Meshtastic placeholder is not created.

::: warning First boot only
Like `MESHTASTIC_NODE_IP`, these vars apply **once**, when MeshMonitor first creates its sources. An install that already has sources never grows a MeshCore source because you added the vars later, and later restarts never change the source, even if you change or remove the vars. Add or edit MeshCore sources in **Dashboard → Sources** from then on. (As with `MESHTASTIC_NODE_IP`, if you delete *every* source and restart with the vars still set, MeshMonitor treats the empty Sources list as a first boot and creates them again.)
:::

See [MeshCore → Headless installs](/features/meshcore#headless-installs-first-boot-env-vars).

### Security & Reverse Proxy Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `TRUST_PROXY` | Trust reverse proxy headers (required for HTTPS behind proxy) | `false` (set `true` or a hop count behind a proxy) |
| `COOKIE_SECURE` | Require HTTPS for cookies | `false` (set `true` when served over HTTPS) |
| `COOKIE_SAMESITE` | Cookie SameSite policy (`strict`, `lax`, or `none`) | `lax` |
| `SESSION_COOKIE_NAME` | Custom session cookie name (useful for multiple instances on same host) | `meshmonitor.sid` |
| `SESSION_MAX_AGE` | Session cookie lifetime in milliseconds | `86400000` (24 hours) |
| `SESSION_ROLLING` | Reset session expiry on each request (keeps active users logged in) | `true` |
| `ALLOWED_ORIGINS` | **REQUIRED for HTTPS/reverse proxy**: Comma-separated list of allowed CORS origins | `http://localhost:8080, http://localhost:3001` |
| `IFRAME_ALLOWED_ORIGINS` | Comma-separated list of origins allowed to embed MeshMonitor in an `<iframe>` (e.g. a Node-RED dashboard). Use `*` to allow any origin. When unset, iframe embedding is blocked. | *(unset - iframe blocked)* |
| `WEBAUTHN_RP_ID` | Hostname that [passkeys](/features/passkeys) bind to (bare hostname, no scheme or port). Optional. | request hostname |
| `WEBAUTHN_ORIGINS` | Comma-separated origins allowed to use [passkeys](/features/passkeys), for example `https://mesh.example.com`. Optional. | `<scheme>://<host>` of the request |

::: tip Embedding MeshMonitor in an iframe
By default MeshMonitor sends `X-Frame-Options: DENY`, which blocks browsers from rendering it inside an `<iframe>`. To embed MeshMonitor in another page (for example a Node-RED dashboard, Home Assistant panel, or internal portal), set `IFRAME_ALLOWED_ORIGINS` to the origin(s) that will host the frame:
```yaml
environment:
  # Allow a single Node-RED dashboard
  - IFRAME_ALLOWED_ORIGINS=http://192.168.1.50:1880
  # Or multiple origins
  - IFRAME_ALLOWED_ORIGINS=http://192.168.1.50:1880,https://portal.example.com
  # Or any origin (not recommended for production)
  - IFRAME_ALLOWED_ORIGINS=*
```
When set, MeshMonitor drops the `X-Frame-Options` header and enforces the same policy via CSP `frame-ancestors`. Only origins in the list (plus the server's own origin) can embed the UI.
:::

::: tip Running Multiple Instances
If you're running multiple MeshMonitor instances on the same host (different ports), set `SESSION_COOKIE_NAME` to a unique value for each instance to avoid session cookie conflicts:
```yaml
# First instance
- SESSION_COOKIE_NAME=meshmonitor-mf.sid
# Second instance
- SESSION_COOKIE_NAME=meshmonitor-lf.sid
```
:::

### Authentication Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `DISABLE_ANONYMOUS` | Disable anonymous access - require login for all features | `false` |
| `DISABLE_LOCAL_AUTH` | Disable local username/password authentication (OIDC only) | `false` |
| `ADMIN_USERNAME` | Override default admin username on first run | `admin` |
| `ADMIN_PASSWORD` | Password for the first admin, used **only** when that account is created on first boot. Never resets an existing admin's password. Must be at least 8 characters; an empty or shorter value logs a warning and falls back to `changeme`. Not printed in the log | `changeme` |

### Rate Limiting Variables

| Variable | Description | Default (Production) | Default (Development) |
|----------|-------------|----------------------|-----------------------|
| `RATE_LIMIT_API` | Max API requests per 15 minutes | `1000` (~1 req/sec) | `10000` |
| `RATE_LIMIT_AUTH` | Max auth attempts per 15 minutes | `5` | `100` |
| `RATE_LIMIT_MESSAGES` | Max messages per minute, per client IP. One bucket covers every send route, including `POST /api/messages/send` | `30` | `100` |
| `RATE_LIMIT_MESHCORE_DEVICE` | Max MeshCore device operations per minute, per client IP. One bucket covers the remote admin console (login and each command), ping, telemetry/neighbour requests and device config changes. Cannot be `unlimited` or `0` | `10` | `60` |

**Note**: Rate limit violations are logged with IP address and path for troubleshooting. Adjust these values based on your usage patterns.

::: warning RATE_LIMIT_MESHCORE_DEVICE uses airtime
Most MeshCore device operations send packets over RF. Remote console commands are encrypted DMs that every repeater on the path relays, and this limit is the only cap on how often they go out. Raise it modestly (for example `20`–`30`) when a quiet mesh makes the default feel slow. It does not change the separate 60-second gap between telemetry, neighbour and time-sync requests, which stays fixed to protect shared meshes.
:::

### Access Logging Variables (for fail2ban)

| Variable | Description | Default |
|----------|-------------|---------|
| `ACCESS_LOG_ENABLED` | Enable Apache-style access logging for fail2ban integration | `false` |
| `ACCESS_LOG_PATH` | Path to access log file | `/data/logs/access.log` |
| `ACCESS_LOG_FORMAT` | Log format (`combined`, `common`, or `tiny`) | `combined` |

**Note**: Requires bind mount for host access. See [Fail2ban Integration](/configuration/fail2ban) for complete setup guide.

### SSO Variables (OIDC)

| Variable | Description | Default |
|----------|-------------|---------|
| `OIDC_ISSUER` | OIDC issuer URL | None (required for SSO) |
| `OIDC_CLIENT_ID` | OIDC client ID | None (required for SSO) |
| `OIDC_CLIENT_SECRET` | OIDC client secret | None (required for SSO) |
| `OIDC_REDIRECT_URI` | Callback URL for OIDC | None (required for SSO) |
| `OIDC_SCOPES` | Space-separated OIDC scopes to request | `openid profile email` |
| `OIDC_AUTO_CREATE_USERS` | Automatically create users on first SSO login | `true` |
| `OIDC_GROUPS_CLAIM` | ID-token claim with the user's groups (dot notation for nested, e.g. `realm_access.roles`) | `groups` |
| `OIDC_ADMIN_GROUPS` | Comma-separated groups that grant admin rights | None |
| `OIDC_ALLOWED_GROUPS` | Comma-separated groups allowed to log in (empty = all) | None |
| `OIDC_ALLOW_HTTP` | Allow HTTP for OIDC (development only, not secure) | `false` |

See the [SSO Setup guide](/configuration/sso) for detailed OIDC configuration.

### Proxy Authentication Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `PROXY_AUTH_ENABLED` | Trust identity headers from an authenticating reverse proxy (requires `TRUST_PROXY`) | `false` |
| `PROXY_AUTH_PROVIDER` | Which proxy's headers to trust: `cloudflare` (`Cf-Access-Jwt-Assertion`), `oauth2-proxy` (`X-Auth-Request-Email` / `-Groups`), `generic` (`PROXY_AUTH_HEADER_*`, default `Remote-User` / `Remote-Groups`), or `auto` (all three, in that order; logs a startup warning) | `auto` |
| `PROXY_AUTH_AUTO_PROVISION` | Create users on their first proxy login | `false` |
| `PROXY_AUTH_ADMIN_GROUPS` | Comma-separated groups that grant admin | None |
| `PROXY_AUTH_ADMIN_EMAILS` | Comma-separated emails that grant admin | None |
| `PROXY_AUTH_NORMAL_USER_GROUPS` | Comma-separated groups allowed in (empty = all) | None |
| `PROXY_AUTH_JWT_GROUPS_CLAIM` | Groups claim in the Cloudflare Access JWT | `groups` |
| `PROXY_AUTH_HEADER_EMAIL` / `PROXY_AUTH_HEADER_GROUPS` | Header names for the `generic` provider | `Remote-User` / `Remote-Groups` |
| `PROXY_AUTH_LOGOUT_URL` | Where to send users after logout | None |
| `PROXY_AUTH_AUDIT_LOGGING` | Log proxy auth events | `true` |

::: warning Pin `PROXY_AUTH_PROVIDER`
In `auto` mode a client can send a header your proxy neither sets nor strips
(for example a `Cf-Access-Jwt-Assertion` header through oauth2-proxy), and it
wins. Set `PROXY_AUTH_PROVIDER` to the proxy you actually run.
:::

### Push Notification Variables (Web Push)

| Variable | Description | Default |
|----------|-------------|---------|
| `VAPID_PUBLIC_KEY` | VAPID public key for web push notifications | None (required for push) |
| `VAPID_PRIVATE_KEY` | VAPID private key for web push notifications | None (required for push) |
| `VAPID_SUBJECT` | VAPID subject (email or URL for contact) | None (required for push) |
| `PUSH_NOTIFICATION_TTL` | Time-to-live for push notifications in seconds (300-86400) | `3600` (1 hour) |

See the [Push Notifications guide](/features/notifications) for setup instructions and key generation.

### Logging Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `LOG_LEVEL` | Log verbosity: `trace`, `debug`, `info`, `warn`, `error` | `debug` in development, `info` in production |

**Note**: `LOG_LEVEL` controls log output independently of `NODE_ENV`. This lets you enable debug logging in production Docker deployments without changing rate limits, cookie warnings, or other `NODE_ENV`-dependent behavior.

### Branding Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `CUSTOM_TITLE` | Overrides the "MeshMonitor" heading on the login page | `MeshMonitor` |
| `CUSTOM_LOGO_URL` | Overrides the login-page logo with your own image (http(s), raster `data:image` — png/jpeg/gif/webp/avif, or same-origin relative URL) | built-in SVG |

**Note**: Both are optional and apply only to the login page. When unset — or when `CUSTOM_LOGO_URL` uses an unsupported scheme such as `javascript:` or a `data:image/svg+xml` URI (rejected because SVG can embed scripts) — MeshMonitor falls back to the default title and logo. Relative paths are resolved against the server's own origin.

### System Management Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `DATA_DIR` | Root directory for application data | `/data` |
| `BACKUP_DIR` | Directory for database backups | `/data/backups` |
| `SYSTEM_BACKUP_DIR` | Directory for full system backups | `/data/system-backups` |
| `RESTORE_FROM_BACKUP` | Path to backup file to restore on startup | None |
| `VERSION_CHECK_DISABLED` | Disable version check and hide update banner | `false` |
| `APPRISE_CONFIG_DIR` | Directory for Apprise notification configuration | None |
| `DUPLICATE_KEY_SCAN_INTERVAL_HOURS` | Hours between duplicate encryption key scans | `24` |

See the [System Backup guide](/features/system-backup) for backup and restore procedures.

## Configuration Files

### Docker Compose

For Docker deployments, configuration is typically done through environment variables in `docker-compose.yml`:

```yaml
services:
  meshmonitor:
    image: ghcr.io/yeraze/meshmonitor:latest
    environment:
      - SESSION_SECRET=your-secret-key-here
    ports:
      - "8080:3001"   # host:container — the app listens on 3001
    volumes:
      - meshmonitor_data:/data
```

### Kubernetes (Helm)

For Kubernetes deployments, use the Helm chart values file:

```yaml
# values.yaml
env:
  meshtasticNodeIp: "192.168.1.100"
  port: "3001"

ingress:
  enabled: true
  host: meshmonitor.example.com
  tls:
    enabled: true
```

For environment variables not covered by the built-in chart fields (CORS, reverse proxy, database, sessions, etc.), use `extraEnv`:

```yaml
extraEnv:
  - name: ALLOWED_ORIGINS
    value: "https://meshmonitor.example.com"
  - name: TRUST_PROXY
    value: "true"
  - name: SESSION_SECRET
    valueFrom:
      secretKeyRef:
        name: meshmonitor-secrets
        key: session-secret
```

This accepts standard Kubernetes env var syntax, including `valueFrom` for Secrets and ConfigMaps.

See the [Production Deployment guide](/configuration/production) for complete Helm configuration.

## Database Configuration

MeshMonitor uses SQLite for data storage by default. The database file is stored in the `data/` directory.

To use PostgreSQL or MySQL instead, or to move existing data to one, see [Choosing a Database](/configuration/database).

### Database Location

- **Docker**: `/data/meshmonitor.db` (mounted as a volume)
- **Bare Metal**: `./data/meshmonitor.db` (relative to project root)

### Backup and Migration

To backup your database:

```bash
# Docker
docker cp meshmonitor:/data/meshmonitor.db ./backup.db

# Bare Metal
cp data/meshmonitor.db backup.db
```

## Security Considerations

### Session Secret

Always set a strong `SESSION_SECRET` in production:

```bash
# Generate a secure random string
openssl rand -base64 32
```

### Database Encryption

The database stores password hashes using bcrypt. User passwords are never stored in plain text.

### HTTPS

Always use HTTPS in production environments. See the [HTTP vs HTTPS guide](/configuration/http-vs-https) for setup instructions.

## Logging

MeshMonitor logs to stdout/stderr by default. Log output uses level prefixes: `[DEBUG]`, `[INFO]`, `[WARN]`, `[ERROR]`.

### Log Levels

Control verbosity with the `LOG_LEVEL` environment variable. Levels are
cumulative — each includes everything above it in this table:

| Level | What is logged |
|-------|---------------|
| `trace` | Firehose — per-packet / per-loop diagnostics. Only enable for a short capture window; far too noisy for steady use. |
| `debug` | Verbose but bounded — routine per-event activity, periodic scheduler cycles, connection handshake steps, state inspection. |
| `info` | **Default in production.** Important, low-frequency events: startup/shutdown, source connect/disconnect, backups/restores/migrations, and deliberate actions taken. An idle container is near-silent at this level. |
| `warn` | Warnings and errors only |
| `error` | Errors only |

If `LOG_LEVEL` is not set, the default depends on `NODE_ENV`:
- `development` or `test` → `debug`
- `production` → `info`

::: tip Troubleshooting in Production
The default `info` level is deliberately quiet — routine per-packet, per-request,
and periodic-scheduler activity is logged at `debug`. To investigate an issue,
raise the level without changing `NODE_ENV` (this avoids side effects like
altered rate limits or cookie warnings):
```yaml
environment:
  - NODE_ENV=production
  - LOG_LEVEL=debug   # or `trace` for the full per-packet firehose
```
:::

### Log Aggregation

Configure log collection in your deployment platform:

- **Docker**: Use `docker logs` or configure a logging driver
- **Kubernetes**: Logs are available via `kubectl logs`
- **Bare Metal**: Redirect output to log files or use a process manager like systemd

## Community Add-ons

Looking for the MQTT Client Proxy, AI Responder, or other sidecar containers? These have moved to the [Community Add-ons](/add-ons/) section.

## Next Steps

- [Connect Serial/USB devices](/configuration/serial-bridge)
- [Connect to Bluetooth devices](/configuration/ble-bridge)
- [Configure meshtasticd](/configuration/meshtasticd)
- [Set up SSO](/configuration/sso)
- [Configure a reverse proxy](/configuration/reverse-proxy)
- [Deploy to production](/configuration/production)
- [Browse community add-ons](/add-ons/)
