# Docker Compose Configurator

::: tip 4.0 Multi-Source
This configurator sets up your **first / primary node only**. The `MESHTASTIC_NODE_IP` / `MESHTASTIC_TCP_PORT` values seed MeshMonitor's first source on initial boot.

- **Add more Meshtastic nodes** — once running, use **Dashboard → Sources → Add Source** in the UI. No container restart, no compose edits.
- **Virtual Node** — enable per-source from **Dashboard → Edit Source → Virtual Node**.
- **Additional bridges or sidecars** (extra BLE Bridge, extra Serial Bridge, a second MQTT Proxy, etc.) — the configurator publishes **one** of each. If you need a second instance for a second node, you'll need to hand-edit the generated `docker-compose.yml` to add another bridge/sidecar service with its own container name, device mapping, and port.

See [Multi-Source](/features/multi-source) for the full source model.
:::

<DockerComposeConfigurator />

## Need Help?

If you encounter any issues with your configuration:

- **Connection issues**: See our [troubleshooting guides](/getting-started#troubleshooting)
- **BLE setup**: Check the [BLE Bridge documentation](/configuration/ble-bridge)
- **Serial/USB setup**: Check the [Serial Bridge documentation](/configuration/serial-bridge)
- **MQTT Proxy setup**: Check the [MQTT Client Proxy documentation](/add-ons/mqtt-proxy)
- **Production deployment**: Review the [Production Deployment guide](/configuration/production)
- **Reverse proxy**: See [Reverse Proxy Configuration](/configuration/reverse-proxy)

## What's Next?

After deploying with the generated configuration:

1. **Configure your node**: Make sure your Meshtastic device is properly configured
2. **Set up notifications**: Configure [push notifications](/features/notifications) for alerts
3. **Security**: Review [security best practices](/configuration/production#security-hardening)
4. **Backups**: Set up [automated backups](/configuration/production#backups)
5. **Monitoring**: Configure [health checks and monitoring](/configuration/production#monitoring)

## Configuration Options Explained

### Connection Types

- **TCP/Network**: For devices with WiFi or Ethernet connectivity. This is the most straightforward option and provides the best performance.
- **Bluetooth (BLE)**: For devices that only have Bluetooth connectivity. Requires the BLE Bridge and a system with Bluetooth hardware.
- **USB/Serial**: For devices connected via USB or serial port. Requires the Serial Bridge and the device to be physically connected to your server.

### Deployment Modes

- **Plain HTTP (LAN)** (default): Direct HTTP on your local network, with production settings. Enter the server's IP or hostname so it lands in `ALLOWED_ORIGINS`; otherwise login works only from `http://localhost`. Use a reverse proxy if you open MeshMonitor to the internet.
- **Reverse Proxy (HTTPS)**: HTTPS through a reverse proxy like nginx, Caddy, or Traefik. Use this for internet access.
- **Development (contributors)**: For people working on MeshMonitor itself. Sets `NODE_ENV=development`, which raises the default rate limits (for example, 100 failed logins per 15 minutes instead of 5). Don't use it for a real install.

### Security Options

- **Plan to use Virtual Node**: Publishes a host port so mobile apps (and the optional MQTT Proxy) can reach MeshMonitor's Virtual Node once you enable it. In 4.0 the Virtual Node is a **per-source** setting — enable it and choose an in-container port in **Dashboard → Edit Source → Virtual Node** after startup. For a headless install, add `ENABLE_VIRTUAL_NODE=true` (and optionally `VIRTUAL_NODE_PORT`) next to `MESHTASTIC_NODE_IP` to turn it on for the Default source on first boot only; see [Headless installs](/configuration/virtual-node#headless-installs-first-boot-env-vars). `VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS` was removed.
- **Make it discoverable** (shown with Virtual Node): lets the Meshtastic app find the Virtual Node on your network by itself. **Host networking** rewrites the compose file with `network_mode: host`, no `ports:` list and `MDNS_ANNOUNCE=true`, and points any other containers in the file at `127.0.0.1`. **Keep bridge networking** leaves the compose file alone and shows a generic Avahi file to install on the Docker host; for one with your source's name, use **Edit Source → Virtual Node → Local network discovery** once MeshMonitor runs. See [Network discovery](/configuration/virtual-node#network-discovery).
- **Disable Anonymous Access**: When enabled, users must authenticate before accessing MeshMonitor. Useful for deployments accessible from the internet.

### Export Format

The configurator can hand you the same deployment in two shapes:

- **docker-compose** (default): a `docker-compose.yml` plus a separate `.env` file holding secrets and credentials. Use this when you run `docker compose up` yourself.
- **Portainer Stack**: a single YAML to paste into Portainer's stack web editor. Portainer has no `.env` file to read, so this format drops `env_file: .env` and instead lists the variables you must set in Portainer's own **Environment variables** form — `SESSION_SECRET`, your database credentials, and the BLE address, depending on what you picked above. See [Deploy with Portainer](/getting-started#deploy-with-portainer) for the step-by-step.

The services, ports, and volumes are identical between the two. Only how the secrets reach the container changes.

### Additional Settings

- **Watchtower (unattended updates)**: Adds a [Watchtower](/configuration/updating#unattended-updates-with-watchtower) service, label-scoped to only watch the `meshmonitor` container, so new releases are pulled and applied automatically.
- **Offline Map Tiles**: Add TileServer GL for serving offline map tiles when internet connectivity is limited.
- **Auto Responder Scripts**: Mount a scripts directory for custom automation scripts.
- **MQTT Client Proxy**: Route MQTT traffic through MeshMonitor instead of your node's WiFi. Useful for nodes with unreliable connectivity or when using Serial/BLE connections. See [MQTT Client Proxy documentation](/add-ons/mqtt-proxy).

## Advanced Topics

For more complex deployments, check out these resources:

- [Kubernetes/Helm Deployment](/configuration/production#kubernetes-with-helm-enterprise-scale)
- [Uptime and High Availability](/configuration/production#high-availability)
- [SSO/OIDC Authentication](/configuration/sso)
- [Custom SSL Certificates](/configuration/reverse-proxy)
- [Database Optimization](/configuration/production#database-optimization)
- [MQTT Client Proxy](/add-ons/mqtt-proxy) - Reliable MQTT for nodes with unreliable WiFi
