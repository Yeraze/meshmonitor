<template>
  <div class="configurator">
    <h2>MeshMonitor Docker Compose Configurator</h2>
    <p class="description">
      Configure your MeshMonitor deployment by selecting your options below. This tool will generate
      a ready-to-use <code>docker-compose.yml</code> and <code>.env</code> file for your setup — or a
      single <strong>Portainer Stack</strong> to paste straight into Portainer's web editor.
    </p>

    <!-- Connection Type -->
    <section class="config-section">
      <h3>1. Connection Type (Primary Node)</h3>
      <p class="help-text">
        How is your <strong>first / primary</strong> Meshtastic node connected? This configurator
        bootstraps a single node — once MeshMonitor is running, add more nodes from
        <strong>Dashboard &rarr; Sources &rarr; Add Source</strong> in the web UI.
      </p>
      <div class="info-box" style="margin-bottom: 1rem;">
        <strong>&#9888; Multiple bridges/sidecars must be added by hand:</strong>
        The configurator publishes <em>one</em> BLE Bridge, <em>one</em> Serial Bridge, and
        <em>one</em> MQTT Proxy. If you need a second BLE/Serial node or a second sidecar
        instance, hand-edit the generated <code>docker-compose.yml</code> to add another
        container with its own name, device mapping, and port — then point it at MeshMonitor
        as an additional source.
      </div>

      <div class="radio-group">
        <label class="radio-option" :class="{ selected: config.connectionType === 'tcp' }">
          <input type="radio" v-model="config.connectionType" value="tcp" />
          <div class="option-content">
            <strong>TCP/Network</strong>
            <span class="option-desc">Direct network connection (WiFi/Ethernet)</span>
          </div>
        </label>

        <label class="radio-option" :class="{ selected: config.connectionType === 'ble' }">
          <input type="radio" v-model="config.connectionType" value="ble" />
          <div class="option-content">
            <strong>Bluetooth (BLE)</strong>
            <span class="option-desc">Bluetooth Low Energy connection via BLE Bridge</span>
          </div>
        </label>

        <label class="radio-option" :class="{ selected: config.connectionType === 'serial' }">
          <input type="radio" v-model="config.connectionType" value="serial" />
          <div class="option-content">
            <strong>USB/Serial</strong>
            <span class="option-desc">USB or serial connection via Serial Bridge</span>
          </div>
        </label>
      </div>
    </section>

    <!-- Connection Details -->
    <section class="config-section">
      <h3>2. Connection Details</h3>

      <div v-if="config.connectionType === 'tcp'" class="form-group">
        <label for="nodeIp">Node IP Address</label>
        <input
          id="nodeIp"
          v-model="config.nodeIp"
          type="text"
          placeholder="192.168.1.100"
          class="text-input"
        />
        <p class="field-help">The IP address of your Meshtastic node</p>

        <label for="nodePort">Node TCP Port</label>
        <input
          id="nodePort"
          v-model="config.nodePort"
          type="number"
          placeholder="4403"
          class="text-input"
        />
        <p class="field-help">Default is 4403</p>
      </div>

      <div v-if="config.connectionType === 'ble'" class="form-group">
        <label for="bleMac">BLE MAC Address</label>
        <input
          id="bleMac"
          v-model="config.bleMac"
          type="text"
          placeholder="AA:BB:CC:DD:EE:FF"
          class="text-input"
        />
        <p class="field-help">
          Find it by running: <code>docker run --rm --privileged -v /var/run/dbus:/var/run/dbus ghcr.io/yeraze/meshtastic-ble-bridge:latest --scan</code>
        </p>
      </div>

      <div v-if="config.connectionType === 'serial'" class="form-group">
        <label for="serialDevice">Serial Device Path</label>
        <input
          id="serialDevice"
          v-model="config.serialDevice"
          type="text"
          placeholder="/dev/ttyUSB0"
          class="text-input"
        />
        <p class="field-help">Common: /dev/ttyUSB0, /dev/ttyACM0 (Linux), /dev/cu.usbserial-* (macOS)</p>

        <label for="baudRate">Baud Rate</label>
        <input
          id="baudRate"
          v-model="config.baudRate"
          type="number"
          placeholder="115200"
          class="text-input"
        />
        <p class="field-help">Default is 115200</p>
      </div>
    </section>

    <!-- Deployment Mode -->
    <section class="config-section">
      <h3>3. Deployment Mode</h3>
      <p class="help-text">How will you access MeshMonitor?</p>

      <div class="radio-group">
        <label class="radio-option" :class="{ selected: config.deploymentMode === 'production-http' }">
          <input type="radio" v-model="config.deploymentMode" value="production-http" />
          <div class="option-content">
            <strong>Plain HTTP (LAN)</strong>
            <span class="option-desc">Direct HTTP on your local network. Use a reverse proxy for internet access.</span>
          </div>
        </label>

        <label class="radio-option" :class="{ selected: config.deploymentMode === 'production-proxy' }">
          <input type="radio" v-model="config.deploymentMode" value="production-proxy" />
          <div class="option-content">
            <strong>Reverse Proxy (HTTPS)</strong>
            <span class="option-desc">HTTPS via nginx, Caddy, or Traefik. Use this for internet access.</span>
          </div>
        </label>

        <label class="radio-option" :class="{ selected: config.deploymentMode === 'development' }">
          <input type="radio" v-model="config.deploymentMode" value="development" />
          <div class="option-content">
            <strong>Development (contributors)</strong>
            <span class="option-desc">For working on MeshMonitor itself. Sets NODE_ENV=development, which loosens login and API rate limits.</span>
          </div>
        </label>
      </div>
    </section>

    <!-- Reverse Proxy Settings -->
    <section v-if="config.deploymentMode === 'production-proxy'" class="config-section">
      <h3>4. Reverse Proxy Settings</h3>

      <div class="form-group">
        <label for="hostname">Hostname/Domain</label>
        <input
          id="hostname"
          v-model="config.hostname"
          type="text"
          placeholder="meshmonitor.example.com"
          class="text-input"
        />
        <p class="field-help">The domain name or hostname where MeshMonitor will be accessed</p>

        <div class="checkbox-group">
          <label class="checkbox-option">
            <input type="checkbox" v-model="config.useHttps" />
            <span>Using HTTPS (recommended)</span>
          </label>
        </div>
      </div>
    </section>

    <!-- Port Configuration -->
    <section class="config-section">
      <h3>{{ config.deploymentMode === 'production-proxy' ? '5' : '4' }}. Port Configuration</h3>

      <div class="form-group">
        <label for="webPort">Web Interface Port</label>
        <input
          id="webPort"
          v-model="config.webPort"
          type="number"
          placeholder="8080"
          class="text-input"
        />
        <p class="field-help">
          {{ config.deploymentMode === 'production-proxy'
            ? 'Port for reverse proxy to connect to (not directly accessible)'
            : 'Port to access MeshMonitor web interface' }}
        </p>
      </div>

      <div v-if="config.deploymentMode !== 'production-proxy'" class="form-group">
        <label for="serverAddress">Server Address (optional)</label>
        <input
          id="serverAddress"
          v-model="config.serverAddress"
          type="text"
          placeholder="192.168.1.50"
          class="text-input"
        />
        <p class="field-help">
          The IP or hostname of the machine running MeshMonitor (no http:// and no port).
          It goes into ALLOWED_ORIGINS; without it, login works only from http://localhost.
        </p>
      </div>
    </section>

    <!-- Security Settings -->
    <section class="config-section">
      <h3>{{ config.deploymentMode === 'production-proxy' ? '6' : '5' }}. Security &amp; Virtual Node</h3>

      <div class="info-box" style="margin-bottom: 1rem;">
        <strong>🆕 4.0 Breaking Change — Virtual Node is now per-source</strong>
        <p style="margin: 0.25rem 0 0 0; font-size: 0.9rem;">
          The old <code>ENABLE_VIRTUAL_NODE</code>, <code>VIRTUAL_NODE_PORT</code>, and
          <code>VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS</code> environment variables
          <strong>were removed</strong> and are not emitted below. Enable Virtual Node
          per source in <strong>Dashboard → Edit Source → Virtual Node</strong> after
          your container starts. See
          <a href="/features/multi-source#virtual-node">Multi-Source: Virtual Node</a>.
        </p>
      </div>

      <div class="checkbox-group">
        <label class="checkbox-option">
          <input type="checkbox" v-model="config.planVirtualNode" />
          <div class="option-content">
            <strong>Plan to use Virtual Node (publish host port)</strong>
            <span class="option-desc">Exposes a host port so mobile apps and MQTT proxy can connect once you enable VN on a source</span>
          </div>
        </label>

        <label class="checkbox-option">
          <input type="checkbox" v-model="config.disableAnonymous" />
          <div class="option-content">
            <strong>Disable Anonymous Access</strong>
            <span class="option-desc">Require authentication for all access</span>
          </div>
        </label>
      </div>

      <div v-if="config.planVirtualNode" class="form-group">
        <label for="virtualNodePort">Virtual Node Host Port</label>
        <input
          id="virtualNodePort"
          v-model="config.virtualNodePort"
          type="number"
          placeholder="4404"
          class="text-input"
        />
        <p class="field-help">
          Host port to publish. Match this value to the <strong>in-container port</strong>
          you set in the Virtual Node section of the source's edit dialog (default: 4404).
        </p>
      </div>

      <!-- Virtual Node discovery over mDNS (#6010) -->
      <details v-if="config.planVirtualNode" class="discovery-block">
        <summary><strong>Make it discoverable</strong> (optional)</summary>
        <p class="help-text">
          MeshMonitor can announce the Virtual Node on your local network, so the Meshtastic
          app lists it under network devices. A container on Docker's default bridge network
          cannot reach your LAN's discovery traffic, so pick one of these.
          <a href="/configuration/virtual-node#network-discovery">Learn more</a>
        </p>

        <div class="radio-group">
          <label class="radio-option" :class="{ selected: config.vnDiscovery === 'host' }">
            <input type="radio" v-model="config.vnDiscovery" value="host" />
            <div class="option-content">
              <strong>Host networking</strong>
              <span class="option-desc">
                MeshMonitor announces the Virtual Node itself. The compose file gets
                <code>network_mode: host</code> and <code>MDNS_ANNOUNCE=true</code>, and loses its
                <code>ports:</code> list. Linux only.
              </span>
            </div>
          </label>

          <label class="radio-option" :class="{ selected: config.vnDiscovery === 'bridge' }">
            <input type="radio" v-model="config.vnDiscovery" value="bridge" />
            <div class="option-content">
              <strong>Keep bridge networking</strong>
              <span class="option-desc">
                The Docker host announces it instead, from a small Avahi file. The compose file
                does not change.
              </span>
            </div>
          </label>
        </div>

        <div v-if="config.vnDiscovery === 'host'" class="info-box">
          <strong>With host networking</strong>
          <ul>
            <li>
              MeshMonitor listens on the host's own ports. The web UI stays on port
              <code>{{ config.webPort }}</code><span v-if="Number(config.webPort) !== 3001"> because the
              file sets <code>PORT={{ config.webPort }}</code></span>, and the Virtual Node uses port
              <code>{{ config.virtualNodePort }}</code> as set on the source.
            </li>
            <li>
              Every other port MeshMonitor opens is on the host too. The file sets
              <code>APPRISE_HOST=127.0.0.1</code> so the built-in Apprise service stays private.
            </li>
            <li v-if="hostNetworkRewrites.length">
              Containers in this file reach MeshMonitor, and MeshMonitor reaches them, through the
              host: {{ hostNetworkRewrites.join('; ') }}.
            </li>
            <li>On Docker Desktop for Windows or macOS this does not reach your LAN. Enter the address in the app by hand.</li>
          </ul>
        </div>

        <div v-else class="file-output discovery-file">
          <p class="field-help">
            Install Avahi on the Docker host (<code>sudo apt install avahi-daemon</code> on Debian and
            Ubuntu), then save this as <code>/etc/avahi/services/{{ avahiFile.filename }}</code>.
            Avahi picks it up without a restart. Check it with <code>{{ avahiCheckCommand }}</code>.
          </p>
          <div class="file-header">
            <h4>{{ avahiFile.filename }}</h4>
            <button @click="copyToClipboard(avahiFile.xml)" class="copy-btn">
              {{ copiedAvahi ? 'Copied!' : 'Copy' }}
            </button>
          </div>
          <pre class="code-block"><code>{{ avahiFile.xml }}</code></pre>
          <p class="field-help">
            This is a generic file with a placeholder name. For one with your source's name and
            radio ID, use <strong>Dashboard → Edit Source → Virtual Node → Local network discovery</strong>
            once MeshMonitor is running. The file does not update itself: if you change the port or
            turn the Virtual Node off, edit or delete it.
          </p>
        </div>
      </details>
    </section>

    <!-- Database Configuration -->
    <section class="config-section">
      <h3>{{ config.deploymentMode === 'production-proxy' ? '7' : '6' }}. Database</h3>
      <p class="help-text">Choose your database backend</p>

      <div class="radio-group">
        <label class="radio-option" :class="{ selected: config.databaseType === 'sqlite' }">
          <input type="radio" v-model="config.databaseType" value="sqlite" />
          <div class="option-content">
            <strong>SQLite (Default)</strong>
            <span class="option-desc">Simple file-based database, no additional setup required</span>
          </div>
        </label>

        <label class="radio-option" :class="{ selected: config.databaseType === 'postgres' }">
          <input type="radio" v-model="config.databaseType" value="postgres" />
          <div class="option-content">
            <strong>PostgreSQL</strong>
            <span class="option-desc">Scalable database for larger deployments, requires PostgreSQL server</span>
          </div>
        </label>

        <label class="radio-option" :class="{ selected: config.databaseType === 'mysql' }">
          <input type="radio" v-model="config.databaseType" value="mysql" />
          <div class="option-content">
            <strong>MySQL / MariaDB</strong>
            <span class="option-desc">Alternative scalable database, supports MySQL 8.x and MariaDB 10.x</span>
          </div>
        </label>
      </div>

      <div v-if="config.databaseType === 'postgres'" class="form-group">
        <div class="checkbox-group">
          <label class="checkbox-option">
            <input type="checkbox" v-model="config.includePostgresContainer" />
            <div class="option-content">
              <strong>Include PostgreSQL Container</strong>
              <span class="option-desc">Add a PostgreSQL container to the stack (or uncheck to use external PostgreSQL)</span>
            </div>
          </label>
        </div>

        <div v-if="!config.includePostgresContainer" class="form-group">
          <label for="postgresHost">PostgreSQL Host</label>
          <input
            id="postgresHost"
            v-model="config.postgresHost"
            type="text"
            placeholder="postgres.example.com"
            class="text-input"
          />
          <p class="field-help">Hostname or IP of your PostgreSQL server</p>

          <label for="postgresPort">PostgreSQL Port</label>
          <input
            id="postgresPort"
            v-model="config.postgresPort"
            type="number"
            placeholder="5432"
            class="text-input"
          />
          <p class="field-help">Default is 5432</p>
        </div>

        <label for="postgresDb">Database Name</label>
        <input
          id="postgresDb"
          v-model="config.postgresDb"
          type="text"
          placeholder="meshmonitor"
          class="text-input"
        />
        <p class="field-help">Name of the PostgreSQL database</p>

        <label for="postgresUser">Database User</label>
        <input
          id="postgresUser"
          v-model="config.postgresUser"
          type="text"
          placeholder="meshmonitor"
          class="text-input"
        />
        <p class="field-help">PostgreSQL username</p>

        <div class="info-box">
          <strong>🐘 PostgreSQL Notes:</strong>
          <ul style="margin: 0.5rem 0 0 0; padding-left: 1.5rem;">
            <li>PostgreSQL password should be set in the .env file (see generated output)</li>
            <li>For existing SQLite installations, see the <a href="/development/database#migrating-from-sqlite-to-postgresql">migration guide</a></li>
            <li>PostgreSQL is recommended for deployments with 1000+ nodes or high message volume</li>
          </ul>
        </div>
      </div>

      <div v-if="config.databaseType === 'mysql'" class="form-group">
        <div class="checkbox-group">
          <label class="checkbox-option">
            <input type="checkbox" v-model="config.includeMySQLContainer" />
            <div class="option-content">
              <strong>Include MySQL Container</strong>
              <span class="option-desc">Add a MySQL container to the stack (or uncheck to use external MySQL/MariaDB)</span>
            </div>
          </label>
        </div>

        <div v-if="!config.includeMySQLContainer" class="form-group">
          <label for="mysqlHost">MySQL Host</label>
          <input
            id="mysqlHost"
            v-model="config.mysqlHost"
            type="text"
            placeholder="mysql.example.com"
            class="text-input"
          />
          <p class="field-help">Hostname or IP of your MySQL/MariaDB server</p>

          <label for="mysqlPort">MySQL Port</label>
          <input
            id="mysqlPort"
            v-model="config.mysqlPort"
            type="number"
            placeholder="3306"
            class="text-input"
          />
          <p class="field-help">Default is 3306</p>
        </div>

        <label for="mysqlDb">Database Name</label>
        <input
          id="mysqlDb"
          v-model="config.mysqlDb"
          type="text"
          placeholder="meshmonitor"
          class="text-input"
        />
        <p class="field-help">Name of the MySQL database</p>

        <label for="mysqlUser">Database User</label>
        <input
          id="mysqlUser"
          v-model="config.mysqlUser"
          type="text"
          placeholder="meshmonitor"
          class="text-input"
        />
        <p class="field-help">MySQL username</p>

        <div class="info-box">
          <strong>🐬 MySQL / MariaDB Notes:</strong>
          <ul style="margin: 0.5rem 0 0 0; padding-left: 1.5rem;">
            <li>MySQL password should be set in the .env file (see generated output)</li>
            <li>For existing SQLite installations, see the <a href="/development/database#migrating-from-sqlite-to-mysql">migration guide</a></li>
            <li>Supports MySQL 8.x and MariaDB 10.x or newer</li>
          </ul>
        </div>
      </div>
    </section>

    <!-- Additional Settings -->
    <section class="config-section">
      <h3>{{ config.deploymentMode === 'production-proxy' ? '8' : '7' }}. Additional Settings</h3>

      <div class="form-group">
        <label for="timezone">Timezone</label>
        <input
          id="timezone"
          v-model="config.timezone"
          type="text"
          placeholder="America/New_York"
          class="text-input"
        />
        <p class="field-help">
          Your timezone (e.g., America/New_York, Europe/London, Asia/Tokyo)
          <a href="https://en.wikipedia.org/wiki/List_of_tz_database_time_zones" target="_blank">See list</a>
        </p>
      </div>

      <div class="form-group">
        <label class="checkbox-label">
          <input type="checkbox" v-model="config.enableWatchtower" />
          Enable Watchtower (unattended updates)
        </label>
        <p class="field-help">
          Adds a <a href="https://github.com/nicholas-fedor/watchtower" target="_blank">Watchtower</a> service,
          label-scoped so it only watches and updates the <code>meshmonitor</code> container.
          <a href="/configuration/updating#unattended-updates-with-watchtower" target="_blank">Learn more</a>
        </p>
      </div>

      <div class="form-group">
        <label class="checkbox-label">
          <input type="checkbox" v-model="config.enableOfflineMaps" />
          Enable Offline Map Tiles (TileServer GL Light)
        </label>
        <p class="field-help">
          Adds a TileServer GL Light container for serving offline map tiles. Supports both vector (.pbf) and raster (.png) tiles for full offline operation.
        </p>
      </div>

      <div v-if="config.enableOfflineMaps" class="form-group">
        <label for="tileServerPort">Tile Server Port</label>
        <input
          id="tileServerPort"
          v-model="config.tileServerPort"
          type="number"
          placeholder="8081"
          class="text-input"
        />
        <p class="field-help">Port for accessing the tile server (default: 8081)</p>

        <div class="info-box">
          <strong>📦 Setup Instructions:</strong>
          <ol>
            <li>Create a <code>./tiles</code> directory next to docker-compose.yml</li>
            <li>Download MBTiles:
              <ul>
                <li><a href="https://openmaptiles.org/downloads/" target="_blank">OpenMapTiles</a> - Pre-made .mbtiles files (easiest)</li>
                <li><a href="https://www.maptiler.com/on-prem-datasets/" target="_blank">MapTiler OSM</a> - Vector tiles for flexible styling</li>
                <li><a href="https://openmaptiles.com/docs/generate/generate-openmaptiles/" target="_blank">Generate custom MBTiles</a> - From OpenStreetMap data</li>
              </ul>
            </li>
            <li>Place <code>.mbtiles</code> files in the <code>./tiles</code> directory</li>
            <li>After starting, access tile server at <code>http://localhost:{{ config.tileServerPort }}</code></li>
            <li>In MeshMonitor Settings → Map Settings, add custom tileset:
              <ul>
                <li><strong>For raster tiles (PNG):</strong> <code>http://localhost:{{ config.tileServerPort }}/styles/basic/{z}/{x}/{y}.png</code></li>
                <li><strong>For vector tiles (PBF):</strong> <code>http://localhost:{{ config.tileServerPort }}/data/v3/{z}/{x}/{y}.pbf</code></li>
              </ul>
            </li>
          </ol>
          <p style="margin-top: 1rem; font-size: 0.9rem;">
            ✨ <strong>TileServer GL Light</strong> supports both vector (.pbf) and raster (.png) tiles with no native dependencies. Runs on all platforms!
          </p>
        </div>
      </div>

      <div class="form-group">
        <label class="checkbox-label">
          <input type="checkbox" v-model="config.enableAutoResponderScripts" />
          Mount Auto Responder Scripts Directory
        </label>
        <p class="field-help">
          Mounts <code>./scripts</code> to <code>/data/scripts</code> for easy management of Auto Responder scripts.
          <a href="/developers/auto-responder-scripting" target="_blank">Learn more</a>
        </p>
      </div>

      <div class="form-group">
        <label class="checkbox-label">
          <input type="checkbox" v-model="config.enableEmbeddedMqttBroker" />
          Expose embedded MQTT broker (port 1883)
        </label>
        <p class="field-help">
          Publishes host port <code>1883</code> so Meshtastic devices can connect <strong>directly</strong>
          to MeshMonitor's built-in MQTT broker. The broker itself is still configured per-source in
          <strong>Dashboard → Sources → Add Source → Embedded MQTT Broker</strong> after the container starts;
          this checkbox only opens the host firewall path. Leave off if you'll only use the
          <em>client-proxy</em> path (devices proxy through their TCP API connection — no extra port needed).
          <a href="/features/mqtt-broker" target="_blank">Learn more</a>
        </p>
      </div>

      <div v-if="config.enableEmbeddedMqttBroker" class="info-box">
        <strong>📡 Embedded MQTT Broker Setup:</strong>
        <ol>
          <li>After container start, go to <strong>Dashboard → Sources → Add Source</strong> and pick <strong>Embedded MQTT Broker</strong>.</li>
          <li>Set a listen port (default <code>1883</code>) and a shared username/password. Devices must use these credentials to publish.</li>
          <li>On each Meshtastic device, set <strong>Device → MQTT</strong> → address to <code>&lt;your-host-ip&gt;:1883</code>, fill in the same credentials, and save. The device opens a TCP socket directly to the broker on the standard MQTT port (<a href="https://www.iana.org/assignments/service-names-port-numbers/service-names-port-numbers.xhtml?search=mqtt" target="_blank">IANA 1883</a>).</li>
          <li>Optional: add one or more <strong>MQTT Bridge</strong> sources for upstream public brokers (e.g. <code>mqtt.meshtastic.org</code>) with filter rules (topic / channel / portnum / geographic bounding box).</li>
        </ol>
        <p style="margin-top: 1rem; font-size: 0.9rem;">
          💡 The broker uses <a href="https://github.com/moscajs/aedes" target="_blank">Aedes</a> (pure-Node MQTT 3.1.1 broker) under the hood.
          TLS (port 8883) and WebSocket listeners are not in v1.
        </p>
      </div>

      <div class="form-group">
        <label class="checkbox-label">
          <input type="checkbox" v-model="config.enableMqttProxy" />
          Enable MQTT Client Proxy Sidecar
        </label>
        <p class="field-help">
          Adds an MQTT proxy container that routes MQTT traffic through MeshMonitor instead of directly from your node.
          Useful when your node has unreliable WiFi or when you want MQTT without running mobile apps.
          <a href="/add-ons/mqtt-proxy" target="_blank">Learn more</a>
        </p>
        <p v-if="config.enableEmbeddedMqttBroker" class="field-help" style="color: var(--vp-c-warning-1, #d97706); margin-top: 0.5rem;">
          ℹ️ The embedded broker (above) already covers this use case natively — no sidecar required.
          Both can coexist (they listen on different ports), but most deployments only need one.
        </p>
      </div>

      <div v-if="config.enableMqttProxy" class="info-box">
        <strong>📡 MQTT Proxy Setup:</strong>
        <ol>
          <li>Configure MQTT on your node with <strong>Client Proxy mode enabled</strong></li>
          <li>
            After the container starts, enable Virtual Node on the source in
            <strong>Dashboard → Edit Source → Virtual Node</strong> using port
            <code>{{ config.virtualNodePort }}</code> (the proxy talks to it over the
            internal Docker network as <code>meshmonitor:{{ config.virtualNodePort }}</code>)
          </li>
          <li>The proxy reads MQTT settings from your node through the Virtual Node — no duplicate configuration needed</li>
          <li>Messages are forwarded bidirectionally between your mesh and the MQTT broker</li>
        </ol>
        <p style="margin-top: 1rem; font-size: 0.9rem;">
          💡 <strong>Credit:</strong> MQTT Proxy by <a href="https://github.com/LN4CY/mqtt-proxy" target="_blank">LN4CY</a>
        </p>
      </div>

      <div v-if="config.enableAutoResponderScripts" class="info-box">
        <strong>🤖 Auto Responder Scripts Setup:</strong>
        <ol>
          <li>Create a <code>./scripts</code> directory next to docker-compose.yml</li>
          <li>Place your Auto Responder scripts (<code>.js</code>, <code>.py</code>, <code>.sh</code>) in <code>./scripts</code></li>
          <li>Make scripts executable: <code>chmod +x ./scripts/YourScript.py</code></li>
          <li>In MeshMonitor, go to <strong>Settings → Automation → Auto Responder</strong></li>
          <li>Add a trigger and select your script from the dropdown</li>
        </ol>
        <p style="margin-top: 1rem; font-size: 0.9rem;">
          💡 <strong>Tip:</strong> You can edit scripts locally in <code>./scripts/</code> and changes are immediately available in the container.
        </p>
      </div>
    </section>

    <!-- Generated Files -->
    <section class="config-section results">
      <h3>{{ config.deploymentMode === 'production-proxy' ? '9' : '8' }}. Generated Configuration</h3>

      <!-- Export format toggle (#3724) -->
      <div class="export-format">
        <span class="export-format-label">Export format:</span>
        <label class="radio-option inline" :class="{ selected: exportFormat === 'compose' }">
          <input type="radio" v-model="exportFormat" value="compose" />
          docker-compose
        </label>
        <label class="radio-option inline" :class="{ selected: exportFormat === 'portainer' }">
          <input type="radio" v-model="exportFormat" value="portainer" />
          Portainer Stack
        </label>
      </div>

      <!-- docker-compose format: compose YAML + .env -->
      <template v-if="exportFormat === 'compose'">
        <div class="file-output">
          <div class="file-header">
            <h4>docker-compose.yml</h4>
            <button @click="copyToClipboard(dockerComposeYaml)" class="copy-btn">
              {{ copiedDockerCompose ? 'Copied!' : 'Copy' }}
            </button>
          </div>
          <pre class="code-block"><code>{{ dockerComposeYaml }}</code></pre>
        </div>

        <div class="file-output">
          <div class="file-header">
            <h4>.env</h4>
            <button @click="copyToClipboard(envFile)" class="copy-btn">
              {{ copiedEnv ? 'Copied!' : 'Copy' }}
            </button>
          </div>
          <pre class="code-block"><code>{{ envFile }}</code></pre>
        </div>
      </template>

      <!-- Portainer format: single stack YAML + env-var callout -->
      <template v-else>
        <div class="file-output">
          <div class="file-header">
            <h4>Portainer Stack</h4>
            <button @click="copyToClipboard(portainerStackYaml)" class="copy-btn">
              {{ copiedPortainer ? 'Copied!' : 'Copy' }}
            </button>
          </div>
          <p class="portainer-hint">Paste this into <strong>Portainer → Stacks → Add stack → Web editor</strong>.</p>
          <pre class="code-block"><code>{{ portainerStackYaml }}</code></pre>
        </div>

        <div v-if="portainerEnvVars.length" class="portainer-env-callout">
          <h4>⚙️ Set these in Portainer's "Environment variables" section</h4>
          <p>
            Instead of a <code>.env</code> file, add each of these under the stack's
            <strong>Environment variables</strong> form before deploying:
          </p>
          <ul>
            <li v-for="v in portainerEnvVars" :key="v.name">
              <code>{{ v.name }}</code> — <span class="env-hint">{{ v.hint }}</span>
            </li>
          </ul>
        </div>
      </template>

      <div class="instructions">
        <h4>Deployment Instructions</h4>
        <ol>
          <!-- Portainer deploy steps -->
          <template v-if="exportFormat === 'portainer'">
            <li>In Portainer, go to <strong>Stacks → Add stack</strong> and give it a name (e.g. <code>meshmonitor</code>).</li>
            <li>Select the <strong>Web editor</strong> and paste the Portainer Stack YAML above.</li>
            <li v-if="portainerEnvVars.length">
              Add each variable from the callout above under <strong>Environment variables</strong> (use "Add environment variable"), setting a secure value for every secret.
            </li>
            <li>Click <strong>Deploy the stack</strong>.</li>
            <li>Access MeshMonitor at {{ accessUrl }}</li>
          </template>
          <!-- docker-compose deploy steps -->
          <template v-else>
            <li>Copy the <code>docker-compose.yml</code> content above and save it to a file named <code>docker-compose.yml</code></li>
            <li>Copy the <code>.env</code> content above and save it to a file named <code>.env</code> in the same directory</li>
            <li v-if="config.deploymentMode !== 'development'">
              Generate a secure session secret: <code>openssl rand -base64 32</code> and update it in the .env file
            </li>
            <li>Run <code>docker compose up -d</code> to start MeshMonitor<span v-if="config.enableWatchtower"> (Watchtower will start alongside it and begin watching for new images)</span></li>
            <li>Access MeshMonitor at {{ accessUrl }}</li>
          </template>
          <!-- Shared post-deploy notes (both formats) -->
          <li>
            <strong>🆕 4.0 — Finish setup in the UI.</strong>
            The <code>MESHTASTIC_NODE_IP</code> / <code>MESHTASTIC_TCP_PORT</code> values
            above bootstrap the <em>first / primary</em> source only. To add more nodes,
            rename the source, or change connection details, use
            <strong>Dashboard → Sources</strong> — no container restart required.
            <span v-if="config.planVirtualNode || config.enableMqttProxy">
              Enable Virtual Node on the source in <strong>Dashboard → Edit Source → Virtual Node</strong>
              using port <code>{{ config.virtualNodePort }}</code> to match the published host port.
            </span>
            See <a href="/features/multi-source">Multi-Source</a> for details.
          </li>
          <li>
            <strong>Additional bridges &amp; sidecars are manual.</strong>
            If a second node also needs BLE Bridge, Serial Bridge, or MQTT Proxy, hand-edit
            this <code>docker-compose.yml</code> to add another container (unique name, unique
            device mapping, unique port), then add it as a source in the UI.
          </li>
        </ol>
      </div>
    </section>
  </div>
</template>

<script setup>
import { ref, computed, watch } from 'vue'
// Shared with the in-app "Local network discovery" panel, so both build the
// same file (#6010).
import { buildAvahiServiceFile, AVAHI_CHECK_COMMAND } from '../../../src/utils/avahiServiceFile.ts'
import { withVirtualNodeSuffix } from '../../../src/utils/virtualNodeMdns.ts'

const config = ref({
  connectionType: 'tcp',
  nodeIp: '192.168.1.100',
  nodePort: 4403,
  bleMac: '',
  serialDevice: '/dev/ttyUSB0',
  baudRate: 115200,
  deploymentMode: 'production-http',
  hostname: '',
  serverAddress: '',
  useHttps: true,
  webPort: 8080,
  planVirtualNode: true,
  virtualNodePort: 4404,
  // 'bridge' leaves the compose file alone and shows an Avahi file; 'host'
  // switches MeshMonitor to host networking so it announces itself (#6010).
  vnDiscovery: 'bridge',
  disableAnonymous: false,
  databaseType: 'sqlite',
  includePostgresContainer: true,
  postgresHost: 'postgres.example.com',
  postgresPort: 5432,
  postgresDb: 'meshmonitor',
  postgresUser: 'meshmonitor',
  includeMySQLContainer: true,
  mysqlHost: 'mysql.example.com',
  mysqlPort: 3306,
  mysqlDb: 'meshmonitor',
  mysqlUser: 'meshmonitor',
  timezone: 'America/New_York',
  enableWatchtower: false,
  enableOfflineMaps: false,
  tileServerPort: 8081,
  enableAutoResponderScripts: false,
  enableMqttProxy: false,
  enableEmbeddedMqttBroker: false
})

const copiedDockerCompose = ref(false)
const copiedEnv = ref(false)
const copiedPortainer = ref(false)
const copiedAvahi = ref(false)

// Host networking for Virtual Node discovery (#6010). Only offered with the
// Virtual Node, so unticking it falls back to the normal bridge layout.
const hostNetwork = computed(() => config.value.planVirtualNode && config.value.vnDiscovery === 'host')

// On the host network MeshMonitor can no longer resolve compose service names,
// so containers it talks to publish their port on 127.0.0.1 and it dials that.
const bundledPostgres = computed(() => config.value.databaseType === 'postgres' && config.value.includePostgresContainer)
const bundledMysql = computed(() => config.value.databaseType === 'mysql' && config.value.includeMySQLContainer)

const hostNetworkRewrites = computed(() => {
  if (!hostNetwork.value) return []
  const notes = []
  if (config.value.connectionType === 'ble') notes.push('the BLE bridge publishes 4403 on 127.0.0.1')
  if (config.value.connectionType === 'serial') notes.push('MeshMonitor dials the serial bridge at 127.0.0.1:4403')
  if (bundledPostgres.value) notes.push('PostgreSQL publishes 5432 on 127.0.0.1')
  if (bundledMysql.value) notes.push('MySQL publishes 3306 on 127.0.0.1')
  if (config.value.enableMqttProxy) notes.push('the MQTT proxy dials host.docker.internal')
  return notes
})

// Generic Avahi file for the bridge choice. The website can't know the
// source name or radio ID, so it uses the fallback name and leaves out `id`.
const avahiCheckCommand = AVAHI_CHECK_COMMAND
const avahiFile = computed(() => {
  const name = withVirtualNodeSuffix('MeshMonitor')
  return buildAvahiServiceFile({
    type: 'meshtastic',
    name,
    port: Number(config.value.virtualNodePort) || 4404,
    txt: { shortname: name, via: 'meshmonitor' },
    label: 'Virtual Node',
  })
})

// Output format: 'compose' (docker-compose.yml + .env) or 'portainer' (single
// stack YAML for Portainer's web editor, secrets via its env-var form). #3724
const exportFormat = ref('compose')

// Auto-publish the Virtual Node host port when MQTT Proxy is enabled
// (MQTT Proxy connects through the Virtual Node, which must be enabled per-source in the UI)
watch(() => config.value.enableMqttProxy, (newValue) => {
  if (newValue && !config.value.planVirtualNode) {
    config.value.planVirtualNode = true
  }
})

const accessUrl = computed(() => {
  if (config.value.deploymentMode === 'production-proxy') {
    const protocol = config.value.useHttps ? 'https' : 'http'
    return `${protocol}://${config.value.hostname || 'yourdomain.com'}`
  }
  return `http://${serverHost.value || 'localhost'}:${config.value.webPort}`
})

// The Server Address field, cut down to a bare host in case the user pasted
// a full URL such as http://192.168.1.50:8080/.
const serverHost = computed(() =>
  config.value.serverAddress
    .trim()
    .replace(/^[a-z]+:\/\//i, '')
    .replace(/\/.*$/, '')
    .replace(/:\d+$/, '')
)

// Origins a browser may load MeshMonitor from when no reverse proxy is in
// front: localhost, plus the LAN address if the user gave one.
const directOrigins = computed(() => {
  const port = config.value.webPort
  const origins = [`http://localhost:${port}`]
  const addr = serverHost.value
  if (addr && addr !== 'localhost') {
    origins.push(`http://${addr}:${port}`)
  }
  return origins.join(',')
})

// Build the compose YAML. `portainer` mode targets Portainer's stack web
// editor: it drops `env_file: .env` (Portainer injects stack env vars from its
// own "Environment variables" form) and passes SESSION_SECRET through as a
// `${SESSION_SECRET}` reference instead. Every other line is identical to the
// docker-compose output, so the two formats never drift (#3724).
function buildComposeLines(portainer) {
  const lines = ['services:']

  // Add PostgreSQL service if needed
  if (config.value.databaseType === 'postgres' && config.value.includePostgresContainer) {
    lines.push('  postgres:')
    lines.push('    image: postgres:16-alpine')
    lines.push('    container_name: meshmonitor-postgres')
    if (hostNetwork.value) {
      // MeshMonitor is on the host network and dials 127.0.0.1 (#6010)
      lines.push('    ports:')
      lines.push('      - "127.0.0.1:5432:5432"')
    }
    lines.push('    restart: unless-stopped')
    lines.push('    volumes:')
    lines.push('      - postgres-data:/var/lib/postgresql/data')
    lines.push('    environment:')
    lines.push(`      - POSTGRES_DB=${config.value.postgresDb}`)
    lines.push(`      - POSTGRES_USER=${config.value.postgresUser}`)
    lines.push('      - POSTGRES_PASSWORD=${POSTGRES_PASSWORD}')
    lines.push(`      - TZ=${config.value.timezone}`)
    lines.push('    healthcheck:')
    lines.push(`      test: ["CMD-SHELL", "pg_isready -U ${config.value.postgresUser} -d ${config.value.postgresDb}"]`)
    lines.push('      interval: 5s')
    lines.push('      timeout: 5s')
    lines.push('      retries: 10')
    lines.push('      start_period: 10s')
    lines.push('')
  }

  // Add MySQL service if needed
  if (config.value.databaseType === 'mysql' && config.value.includeMySQLContainer) {
    lines.push('  mysql:')
    lines.push('    image: mysql:8.0')
    lines.push('    container_name: meshmonitor-mysql')
    if (hostNetwork.value) {
      // MeshMonitor is on the host network and dials 127.0.0.1 (#6010)
      lines.push('    ports:')
      lines.push('      - "127.0.0.1:3306:3306"')
    }
    lines.push('    restart: unless-stopped')
    lines.push('    volumes:')
    lines.push('      - mysql-data:/var/lib/mysql')
    lines.push('    environment:')
    lines.push(`      - MYSQL_DATABASE=${config.value.mysqlDb}`)
    lines.push(`      - MYSQL_USER=${config.value.mysqlUser}`)
    lines.push('      - MYSQL_PASSWORD=${MYSQL_PASSWORD}')
    lines.push('      - MYSQL_ROOT_PASSWORD=${MYSQL_ROOT_PASSWORD}')
    lines.push(`      - TZ=${config.value.timezone}`)
    lines.push('    healthcheck:')
    lines.push('      test: ["CMD", "mysqladmin", "ping", "-h", "localhost"]')
    lines.push('      interval: 5s')
    lines.push('      timeout: 5s')
    lines.push('      retries: 10')
    lines.push('      start_period: 15s')
    lines.push('')
  }

  // Add bridge services if needed
  if (config.value.connectionType === 'ble') {
    lines.push('  ble-bridge:')
    lines.push('    image: ghcr.io/yeraze/meshtastic-ble-bridge:latest')
    lines.push('    container_name: meshmonitor-ble-bridge')
    lines.push('    privileged: true')
    if (hostNetwork.value) {
      // MeshMonitor is on the host network and dials 127.0.0.1 (#6010)
      lines.push('    ports:')
      lines.push('      - "127.0.0.1:4403:4403"')
    }
    lines.push('    restart: unless-stopped')
    lines.push('    volumes:')
    lines.push('      - /var/run/dbus:/var/run/dbus')
    lines.push('      - /var/lib/bluetooth:/var/lib/bluetooth:ro')
    lines.push('    environment:')
    lines.push('      - BLE_ADDRESS=${BLE_ADDRESS}')
    lines.push('      # Touched every 10s while the BLE link is up; read by the healthcheck')
    lines.push('      - HEALTH_FILE=/tmp/ble-bridge.health')
    lines.push('    command: ${BLE_ADDRESS}')
    lines.push('    # Healthy only while the BLE link is up. The bridge exits when it cannot')
    lines.push('    # reconnect, and restart: unless-stopped starts it again.')
    lines.push('    healthcheck:')
    lines.push('      test: ["CMD", "python3", "-c", "import os, sys, time; f = \'/tmp/ble-bridge.health\'; sys.exit(0 if os.path.exists(f) and time.time() - os.path.getmtime(f) < 60 else 1)"]')
    lines.push('      interval: 30s')
    lines.push('      timeout: 10s')
    lines.push('      retries: 3')
    lines.push('      start_period: 60s')
    lines.push('')
  } else if (config.value.connectionType === 'serial') {
    lines.push('  serial-bridge:')
    lines.push('    image: ghcr.io/yeraze/meshtastic-serial-bridge:latest')
    lines.push('    container_name: meshtastic-serial-bridge')
    lines.push('    devices:')
    lines.push(`      - ${config.value.serialDevice}:${config.value.serialDevice}`)
    lines.push('    ports:')
    lines.push('      - "4403:4403"')
    lines.push('    restart: unless-stopped')
    lines.push('    environment:')
    lines.push(`      - SERIAL_DEVICE=${config.value.serialDevice}`)
    lines.push(`      - BAUD_RATE=${config.value.baudRate}`)
    lines.push('      - TCP_PORT=4403')
    lines.push('')
  }

  // MeshMonitor service
  lines.push('  meshmonitor:')
  lines.push('    image: ghcr.io/yeraze/meshmonitor:latest')
  lines.push('    container_name: meshmonitor')
  if (config.value.enableWatchtower) {
    // Scopes Watchtower to only this container (WATCHTOWER_LABEL_ENABLE below)
    lines.push('    labels:')
    lines.push('      - com.centurylinklabs.watchtower.enable=true')
  }
  if (hostNetwork.value) {
    // Host networking lets MeshMonitor announce the Virtual Node over mDNS
    // (#6010). It listens on the host's ports directly, so there is no ports: list.
    lines.push('    # Host networking: needed to announce the Virtual Node on your LAN.')
    lines.push('    # MeshMonitor listens on the host\'s ports directly, so no ports: list.')
    lines.push('    network_mode: host')
  } else {
    lines.push('    ports:')
    lines.push(`      - "${config.value.webPort}:3001"`)
    if (config.value.planVirtualNode && config.value.connectionType !== 'ble') {
      // Publishes the host port for Virtual Node. The in-container port
      // must match — configure it per-source in Dashboard → Edit Source → Virtual Node.
      lines.push(`      - "${config.value.virtualNodePort}:${config.value.virtualNodePort}"`)
    }
    if (config.value.enableEmbeddedMqttBroker) {
      // Publishes the embedded MQTT broker's standard port. The broker itself
      // is configured per-source in Dashboard → Sources → Add Source.
      lines.push('      - "1883:1883"  # Embedded MQTT broker — devices connect here for direct-TCP MQTT')
    }
  }
  lines.push('    restart: unless-stopped')
  lines.push('    volumes:')
  lines.push('      - meshmonitor-data:/data')
  if (config.value.enableAutoResponderScripts) {
    lines.push('      # Mount local scripts directory for Auto Responder scripts')
    lines.push('      - ./scripts:/data/scripts')
  }
  // Portainer supplies secrets via its own env-var form, not an .env file.
  if (!portainer) {
    lines.push('    env_file: .env')
  }
  lines.push('    environment:')

  // Node environment
  if (config.value.deploymentMode === 'development') {
    lines.push('      - NODE_ENV=development')
  } else {
    lines.push('      - NODE_ENV=production')
    // In Portainer mode SESSION_SECRET can't come from .env, so reference it
    // as a stack env var (set it in Portainer's Environment variables form).
    if (portainer) {
      lines.push('      - SESSION_SECRET=${SESSION_SECRET}')
    }
  }

  lines.push(`      - TZ=${config.value.timezone}`)

  if (hostNetwork.value) {
    // The image listens on 3001; keep the UI on the port the user chose.
    if (Number(config.value.webPort) !== 3001) {
      lines.push(`      - PORT=${config.value.webPort}`)
    }
    lines.push('      - MDNS_ANNOUNCE=true')
    lines.push('      # Keep the built-in Apprise API off the LAN (it would bind every host address)')
    lines.push('      - APPRISE_HOST=127.0.0.1')
  }

  // Connection settings
  if (config.value.connectionType === 'tcp') {
    lines.push(`      - MESHTASTIC_NODE_IP=${config.value.nodeIp}`)
    if (config.value.nodePort !== 4403) {
      lines.push(`      - MESHTASTIC_NODE_PORT=${config.value.nodePort}`)
    }
  } else if (config.value.connectionType === 'ble') {
    lines.push(`      - MESHTASTIC_NODE_IP=${hostNetwork.value ? '127.0.0.1' : 'meshmonitor-ble-bridge'}`)
  } else if (config.value.connectionType === 'serial') {
    lines.push(`      - MESHTASTIC_NODE_IP=${hostNetwork.value ? '127.0.0.1' : 'meshtastic-serial-bridge'}`)
  }

  // Production settings
  if (config.value.deploymentMode === 'production-proxy') {
    lines.push('      - TRUST_PROXY=true')
    if (config.value.useHttps) {
      lines.push('      - COOKIE_SECURE=true')
    }
    const protocol = config.value.useHttps ? 'https' : 'http'
    lines.push(`      - ALLOWED_ORIGINS=${protocol}://${config.value.hostname}`)
  } else if (config.value.deploymentMode === 'production-http') {
    lines.push('      - COOKIE_SECURE=false')
    lines.push(`      - ALLOWED_ORIGINS=${directOrigins.value}`)
  } else {
    lines.push(`      - ALLOWED_ORIGINS=${directOrigins.value}`)
  }

  // Virtual Node is configured per-source in the UI starting in 4.0
  // (ENABLE_VIRTUAL_NODE / VIRTUAL_NODE_PORT / VIRTUAL_NODE_ALLOW_ADMIN_COMMANDS env vars were removed).
  // The host port above is published so the in-container VN (set in Dashboard → Edit Source)
  // is reachable from mobile apps and the MQTT Proxy.

  // Disable Anonymous
  if (config.value.disableAnonymous) {
    lines.push('      - DISABLE_ANONYMOUS=true')
  }

  // Database configuration
  if (config.value.databaseType === 'postgres') {
    if (config.value.includePostgresContainer) {
      const pgHost = hostNetwork.value ? '127.0.0.1' : 'postgres'
      lines.push(`      - DATABASE_URL=postgres://\${POSTGRES_USER}:\${POSTGRES_PASSWORD}@${pgHost}:5432/${config.value.postgresDb}`)
    } else {
      lines.push(`      - DATABASE_URL=postgres://\${POSTGRES_USER}:\${POSTGRES_PASSWORD}@${config.value.postgresHost}:${config.value.postgresPort}/${config.value.postgresDb}`)
    }
  } else if (config.value.databaseType === 'mysql') {
    if (config.value.includeMySQLContainer) {
      const myHost = hostNetwork.value ? '127.0.0.1' : 'mysql'
      lines.push(`      - DATABASE_URL=mysql://\${MYSQL_USER}:\${MYSQL_PASSWORD}@${myHost}:3306/${config.value.mysqlDb}`)
    } else {
      lines.push(`      - DATABASE_URL=mysql://\${MYSQL_USER}:\${MYSQL_PASSWORD}@${config.value.mysqlHost}:${config.value.mysqlPort}/${config.value.mysqlDb}`)
    }
  }

  // Dependencies
  const hasDeps = config.value.connectionType === 'ble' || config.value.connectionType === 'serial' ||
                  (config.value.databaseType === 'postgres' && config.value.includePostgresContainer) ||
                  (config.value.databaseType === 'mysql' && config.value.includeMySQLContainer)

  if (hasDeps) {
    lines.push('    depends_on:')
    if (config.value.connectionType === 'ble') {
      // service_started, not service_healthy: the bridge is healthy only while
      // the BLE link is up, and MeshMonitor reconnects on its own.
      lines.push('      ble-bridge:')
      lines.push('        condition: service_started')
    } else if (config.value.connectionType === 'serial') {
      lines.push('      - serial-bridge')
    }
    if (config.value.databaseType === 'postgres' && config.value.includePostgresContainer) {
      lines.push('      postgres:')
      lines.push('        condition: service_healthy')
    }
    if (config.value.databaseType === 'mysql' && config.value.includeMySQLContainer) {
      lines.push('      mysql:')
      lines.push('        condition: service_healthy')
    }
  }

  // Add Watchtower if unattended updates are enabled
  if (config.value.enableWatchtower) {
    lines.push('')
    lines.push('  # Watchtower - unattended updates, scoped to the meshmonitor container only')
    lines.push('  watchtower:')
    lines.push('    image: nickfedor/watchtower:1.14.2')
    lines.push('    container_name: watchtower')
    lines.push('    restart: unless-stopped')
    lines.push('    volumes:')
    lines.push('      - /var/run/docker.sock:/var/run/docker.sock')
    lines.push('    environment:')
    lines.push('      # Only touch containers labeled watchtower.enable=true (see meshmonitor service above)')
    lines.push('      - WATCHTOWER_LABEL_ENABLE=true')
    lines.push('      # Check for new images once a day (seconds)')
    lines.push('      - WATCHTOWER_POLL_INTERVAL=86400')
    lines.push('      # Remove old images after a successful update')
    lines.push('      - WATCHTOWER_CLEANUP=true')
  }

  // Add TileServer GL if offline maps are enabled
  if (config.value.enableOfflineMaps) {
    lines.push('')
    lines.push('  # Offline map tile server')
    lines.push('  tileserver:')
    lines.push('    image: maptiler/tileserver-gl-light:latest')
    lines.push('    container_name: meshmonitor-tileserver')
    lines.push('    ports:')
    lines.push(`      - "${config.value.tileServerPort}:8080"`)
    lines.push('    restart: unless-stopped')
    lines.push('    volumes:')
    lines.push('      # Mount local tiles directory (create ./tiles and place .mbtiles files here)')
    lines.push('      - ./tiles:/data')
    lines.push('    environment:')
    lines.push('      - VERBOSE=true')
    lines.push('    command: --verbose')
  }

  // Add MQTT Proxy if enabled
  if (config.value.enableMqttProxy) {
    lines.push('')
    lines.push('  # MQTT Client Proxy - routes MQTT through MeshMonitor instead of node WiFi')
    lines.push('  # Credit: https://github.com/LN4CY/mqtt-proxy')
    lines.push('  mqtt-proxy:')
    lines.push('    image: ghcr.io/ln4cy/mqtt-proxy:master')
    lines.push('    container_name: meshmonitor-mqtt-proxy')
    lines.push('    restart: unless-stopped')
    if (hostNetwork.value) {
      // MeshMonitor is on the host network, so reach it through the host (#6010)
      lines.push('    extra_hosts:')
      lines.push('      - "host.docker.internal:host-gateway"')
    }
    lines.push('    environment:')
    lines.push('      - INTERFACE_TYPE=tcp')
    lines.push(`      - TCP_NODE_HOST=${hostNetwork.value ? 'host.docker.internal' : 'meshmonitor'}`)
    lines.push(`      - TCP_NODE_PORT=${config.value.virtualNodePort}`)
    lines.push('      - LOG_LEVEL=INFO')
    lines.push('      - TCP_TIMEOUT=300')
    lines.push('      - CONFIG_WAIT_TIMEOUT=60')
    lines.push('      - HEALTH_CHECK_ACTIVITY_TIMEOUT=300')
    lines.push('    depends_on:')
    lines.push('      - meshmonitor')
    lines.push('    healthcheck:')
    lines.push('      test: ["CMD-SHELL", "test -f /tmp/healthy && find /tmp/healthy -mmin -1 | grep -q healthy"]')
    lines.push('      interval: 30s')
    lines.push('      timeout: 10s')
    lines.push('      retries: 3')
    lines.push('      start_period: 60s')
  }

  lines.push('')
  lines.push('volumes:')
  lines.push('  meshmonitor-data:')
  lines.push('    driver: local')
  if (config.value.databaseType === 'postgres' && config.value.includePostgresContainer) {
    lines.push('  postgres-data:')
    lines.push('    driver: local')
  }
  if (config.value.databaseType === 'mysql' && config.value.includeMySQLContainer) {
    lines.push('  mysql-data:')
    lines.push('    driver: local')
  }

  return lines
}

const dockerComposeYaml = computed(() => buildComposeLines(false).join('\n'))
const portainerStackYaml = computed(() => buildComposeLines(true).join('\n'))

// The env vars a Portainer user must set in the stack's "Environment
// variables" form — the `${…}` references the stack YAML leaves unresolved.
// Mirrors the secrets the .env file carries in docker-compose mode.
const portainerEnvVars = computed(() => {
  const vars = []
  if (config.value.deploymentMode !== 'development') {
    vars.push({ name: 'SESSION_SECRET', hint: 'openssl rand -base64 32' })
  }
  if (config.value.databaseType === 'postgres') {
    vars.push({ name: 'POSTGRES_USER', hint: `e.g. ${config.value.postgresUser}` })
    vars.push({ name: 'POSTGRES_PASSWORD', hint: 'openssl rand -base64 24' })
  }
  if (config.value.databaseType === 'mysql') {
    vars.push({ name: 'MYSQL_USER', hint: `e.g. ${config.value.mysqlUser}` })
    vars.push({ name: 'MYSQL_PASSWORD', hint: 'openssl rand -base64 24' })
    if (config.value.includeMySQLContainer) {
      vars.push({ name: 'MYSQL_ROOT_PASSWORD', hint: 'openssl rand -base64 24' })
    }
  }
  if (config.value.connectionType === 'ble') {
    vars.push({ name: 'BLE_ADDRESS', hint: config.value.bleMac || 'AA:BB:CC:DD:EE:FF' })
  }
  return vars
})

const envFile = computed(() => {
  const lines = ['# MeshMonitor Configuration']
  lines.push('# Generated by MeshMonitor Docker Compose Configurator')
  lines.push('')

  // Connection settings - only for BLE bridge
  if (config.value.connectionType === 'ble') {
    lines.push('# BLE Bridge Configuration')
    lines.push(`BLE_ADDRESS=${config.value.bleMac || 'AA:BB:CC:DD:EE:FF'}`)
    lines.push('')
  }

  // Production session secret - this is the ONLY setting that should be in .env
  if (config.value.deploymentMode !== 'development') {
    lines.push('# Session secret. Generate one and uncomment the line below:')
    lines.push('#   openssl rand -base64 32')
    lines.push('# Left unset, MeshMonitor picks a random secret at each start')
    lines.push('# (everyone is signed out on restart). Never use a shared example value.')
    lines.push('# SESSION_SECRET=')
    lines.push('')
  }

  // PostgreSQL credentials
  if (config.value.databaseType === 'postgres') {
    lines.push('# PostgreSQL Configuration')
    lines.push(`POSTGRES_USER=${config.value.postgresUser}`)
    lines.push('# IMPORTANT: Set a secure password for PostgreSQL!')
    lines.push('# Run: openssl rand -base64 24')
    lines.push('POSTGRES_PASSWORD=REPLACE_WITH_SECURE_PASSWORD')
    lines.push('')
  }

  // MySQL credentials
  if (config.value.databaseType === 'mysql') {
    lines.push('# MySQL Configuration')
    lines.push(`MYSQL_USER=${config.value.mysqlUser}`)
    lines.push('# IMPORTANT: Set secure passwords for MySQL!')
    lines.push('# Run: openssl rand -base64 24')
    lines.push('MYSQL_PASSWORD=REPLACE_WITH_SECURE_PASSWORD')
    lines.push('MYSQL_ROOT_PASSWORD=REPLACE_WITH_SECURE_ROOT_PASSWORD')
    lines.push('')
  }

  // All other settings are configured in docker-compose.yml environment section

  return lines.join('\n')
})

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text)
    if (text === portainerStackYaml.value) {
      copiedPortainer.value = true
      setTimeout(() => { copiedPortainer.value = false }, 2000)
    } else if (text === dockerComposeYaml.value) {
      copiedDockerCompose.value = true
      setTimeout(() => { copiedDockerCompose.value = false }, 2000)
    } else if (text === avahiFile.value.xml) {
      copiedAvahi.value = true
      setTimeout(() => { copiedAvahi.value = false }, 2000)
    } else {
      copiedEnv.value = true
      setTimeout(() => { copiedEnv.value = false }, 2000)
    }
  } catch (err) {
    console.error('Failed to copy:', err)
  }
}
</script>

<style scoped>
.configurator {
  max-width: 900px;
  margin: 0 auto;
  padding: 2rem 0;
}

.description {
  color: var(--vp-c-text-2);
  margin-bottom: 2rem;
}

.config-section {
  margin-bottom: 3rem;
  padding: 1.5rem;
  background-color: var(--vp-c-bg-soft);
  border-radius: 8px;
}

.config-section h3 {
  margin-top: 0;
  margin-bottom: 0.5rem;
  border-bottom: 2px solid var(--vp-c-brand);
  padding-bottom: 0.5rem;
}

.help-text {
  color: var(--vp-c-text-2);
  margin-bottom: 1rem;
  font-size: 0.95rem;
}

.radio-group {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}

.radio-option {
  display: flex;
  align-items: flex-start;
  padding: 1rem;
  border: 2px solid var(--vp-c-divider);
  border-radius: 6px;
  cursor: pointer;
  transition: all 0.2s;
}

.radio-option:hover {
  border-color: var(--vp-c-brand);
  background-color: var(--vp-c-bg);
}

.radio-option.selected {
  border-color: var(--vp-c-brand);
  background-color: var(--vp-c-bg);
}

.radio-option input[type="radio"] {
  margin-right: 0.75rem;
  margin-top: 0.25rem;
  cursor: pointer;
}

.option-content {
  display: flex;
  flex-direction: column;
  flex: 1;
}

.option-desc {
  font-size: 0.9rem;
  color: var(--vp-c-text-2);
  margin-top: 0.25rem;
}

.form-group {
  margin-top: 1rem;
}

.form-group label {
  display: block;
  margin-bottom: 0.5rem;
  font-weight: 500;
}

.text-input {
  width: 100%;
  padding: 0.5rem 0.75rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 4px;
  font-size: 1rem;
  font-family: var(--vp-font-family-mono);
  background-color: var(--vp-c-bg);
  color: var(--vp-c-text-1);
}

.text-input:focus {
  outline: none;
  border-color: var(--vp-c-brand);
}

.field-help {
  font-size: 0.85rem;
  color: var(--vp-c-text-2);
  margin-top: 0.25rem;
  margin-bottom: 1rem;
}

.field-help code {
  font-size: 0.8rem;
  padding: 0.1rem 0.3rem;
  background-color: var(--vp-c-bg-soft);
  border-radius: 3px;
}

.checkbox-group {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
  margin-top: 1rem;
}

.checkbox-option {
  display: flex;
  align-items: flex-start;
  cursor: pointer;
  padding: 0.75rem;
  border-radius: 6px;
  transition: background-color 0.2s;
}

.checkbox-option:hover {
  background-color: var(--vp-c-bg);
}

.checkbox-option input[type="checkbox"] {
  margin-right: 0.75rem;
  margin-top: 0.25rem;
  cursor: pointer;
}

.results {
  background-color: var(--vp-c-bg);
  border: 2px solid var(--vp-c-brand);
}

.file-output {
  margin-bottom: 2rem;
}

.file-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
  margin-bottom: 0.5rem;
}

.file-header h4 {
  margin: 0;
  font-family: var(--vp-font-family-mono);
}

.copy-btn {
  padding: 0.4rem 1rem;
  background-color: var(--vp-c-brand);
  color: white;
  border: none;
  border-radius: 4px;
  cursor: pointer;
  font-size: 0.9rem;
  transition: background-color 0.2s;
}

.copy-btn:hover {
  background-color: var(--vp-c-brand-dark);
}

.code-block {
  background-color: var(--vp-code-block-bg);
  padding: 1rem;
  border-radius: 6px;
  overflow-x: auto;
  font-size: 0.9rem;
  line-height: 1.5;
}

.code-block code {
  font-family: var(--vp-font-family-mono);
  color: var(--vp-c-text-1);
}

.instructions {
  margin-top: 2rem;
  padding: 1.5rem;
  background-color: var(--vp-c-bg-soft);
  border-radius: 6px;
  border-left: 4px solid var(--vp-c-brand);
}

.instructions h4 {
  margin-top: 0;
  margin-bottom: 1rem;
}

.instructions ol {
  margin: 0;
  padding-left: 1.5rem;
}

.instructions li {
  margin-bottom: 0.75rem;
}

.instructions code {
  font-size: 0.9rem;
  padding: 0.1rem 0.4rem;
  background-color: var(--vp-code-bg);
  border-radius: 3px;
}

.info-box {
  margin-top: 1rem;
  padding: 1rem;
  background-color: var(--vp-c-bg);
  border-radius: 6px;
  border-left: 4px solid var(--vp-c-brand);
}

.info-box strong {
  display: block;
  margin-bottom: 0.5rem;
  color: var(--vp-c-brand);
}

.info-box ol {
  margin: 0.5rem 0 0 0;
  padding-left: 1.5rem;
}

.info-box li {
  margin-bottom: 0.5rem;
  font-size: 0.9rem;
  line-height: 1.5;
}

.info-box code {
  font-size: 0.85rem;
  padding: 0.1rem 0.3rem;
  background-color: var(--vp-code-bg);
  border-radius: 3px;
}

.info-box a {
  color: var(--vp-c-brand);
  text-decoration: underline;
}

/* Virtual Node discovery block (#6010) */
.discovery-block {
  margin-top: 1rem;
  padding: 0.75rem 1rem;
  border: 1px solid var(--vp-c-divider);
  border-radius: 6px;
  background-color: var(--vp-c-bg);
}

.discovery-block summary {
  cursor: pointer;
}

.discovery-block[open] summary {
  margin-bottom: 0.75rem;
}

.discovery-block .info-box ul {
  margin: 0.5rem 0 0 0;
  padding-left: 1.5rem;
}

.discovery-block .info-box li {
  margin-bottom: 0.5rem;
  font-size: 0.9rem;
  line-height: 1.5;
}

.discovery-file {
  margin-top: 1rem;
  margin-bottom: 0;
}

/* Export format toggle (#3724) */
.export-format {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 0.75rem;
  margin-bottom: 1.25rem;
}

.export-format-label {
  font-weight: 600;
}

.radio-option.inline {
  display: inline-flex;
  width: auto;
  margin: 0;
  padding: 0.4rem 0.9rem;
}

.portainer-hint {
  font-size: 0.9rem;
  color: var(--vp-c-text-2);
  margin: 0.25rem 0 0.5rem;
}

.portainer-env-callout {
  border: 1px solid var(--vp-c-brand);
  border-radius: 8px;
  padding: 1rem 1.25rem;
  margin-bottom: 1.5rem;
  background: var(--vp-c-bg-soft);
}

.portainer-env-callout h4 {
  margin-top: 0;
}

.portainer-env-callout ul {
  margin: 0.5rem 0 0;
  padding-left: 1.25rem;
}

.portainer-env-callout .env-hint {
  color: var(--vp-c-text-2);
  font-size: 0.9rem;
}
</style>
