# MeshMonitor Proxmox LXC Deployment Guide

This guide covers deploying MeshMonitor in a Proxmox VE LXC container using our pre-built templates.

## Table of Contents

- [Overview](#overview)
- [Prerequisites](#prerequisites)
- [Quick Start](#quick-start)
- [Detailed Installation](#detailed-installation)
- [Configuration](#configuration)
- [Network Setup](#network-setup)
- [Backup and Restore](#backup-and-restore)
- [Troubleshooting](#troubleshooting)
- [Updating](#updating)
- [Limitations](#limitations)

## Overview

MeshMonitor can be deployed in Proxmox VE using LXC (Linux Containers) as an alternative to Docker. This deployment method provides:

- **Lightweight**: LXC containers have minimal overhead compared to VMs
- **Integrated**: Native Proxmox VE management and monitoring
- **Secure**: Unprivileged containers with systemd process management
- **Simple**: Pre-built templates for easy deployment
- **Updatable**: Templates are git-native from first boot — `meshmonitor-update` handles future in-place upgrades without redeploying

**Note**: Docker remains the primary supported deployment method with the most features. LXC is provided as a community-supported alternative for Proxmox users.

## Prerequisites

### Proxmox VE Requirements

- **Proxmox VE**: Version 7.0 or later
- **Storage**: At least 4 GB available for container (8 GB recommended)
- **Network**: Bridge network configured (typically `vmbr0`)
- **Resources**:
  - Minimum: 1 CPU core, 512MB RAM (enough to run MeshMonitor, not for an
    update that builds it)
  - Recommended: 2 CPU cores, 2GB RAM, 1GB swap
  - Stable and release-candidate updates install a pre-built runtime (about
    75 MB download) and need no build. An update that builds the app inside
    the container (development mode, or a release with no matching pre-built
    runtime) needs far more memory than running it. `meshmonitor-update`
    checks before it stops anything; see [Update memory](#update-memory).

### Meshtastic Requirements

- Meshtastic node accessible via TCP/IP
- Network connectivity between container and node
- Node connection is configured via the MeshMonitor web UI after first login

## Quick Start

**Note**: Replace `<version>` with the actual version number from the [releases page](https://github.com/yeraze/meshmonitor/releases) (e.g., `4.12.0`). The generic "latest" URL does not work due to GitHub's asset naming requirements.

```bash
# 1. Download template on your computer
wget https://github.com/yeraze/meshmonitor/releases/download/v<version>/meshmonitor-<version>-amd64.tar.gz

# 2. Upload to Proxmox server
scp meshmonitor-<version>-amd64.tar.gz root@YOUR-PROXMOX-IP:/var/lib/vz/template/cache/

# 3. Create container via Proxmox web UI (see Detailed Installation below)

# 4. Start container and run post-install setup
pct start CONTAINER-ID
pct enter CONTAINER-ID
bash /opt/meshmonitor/lxc/proxmox/post-install.sh

# 5. Access web UI — URL is printed by post-install.sh
# Open browser to: http://CONTAINER-IP:3001
# Default login: admin / changeme (change immediately)
# Add your node from the dashboard's Sources sidebar (+ button)
```

## Detailed Installation

### Step 1: Download the LXC Template

1. Go to the [MeshMonitor Releases](https://github.com/yeraze/meshmonitor/releases) page
2. Find the latest release version number (e.g., `v4.12.0`)
3. Download the `meshmonitor-<version>-amd64.tar.gz` file for that version
4. Optionally download the `.sha256` file to verify integrity

**Example download** (replace `<version>` with the current version):
```bash
wget https://github.com/yeraze/meshmonitor/releases/download/v<version>/meshmonitor-<version>-amd64.tar.gz
wget https://github.com/yeraze/meshmonitor/releases/download/v<version>/meshmonitor-<version>-amd64.tar.gz.sha256
```

**Verify checksum (optional)**:
```bash
sha256sum -c meshmonitor-<version>-amd64.tar.gz.sha256
```

### Step 2: Upload Template to Proxmox

Upload the template to your Proxmox server's template storage:

```bash
scp meshmonitor-<version>-amd64.tar.gz root@YOUR-PROXMOX-IP:/var/lib/vz/template/cache/
```

### Step 3: Create Container from Template

#### Via Proxmox Web UI:

1. **Navigate**: Datacenter → Node → Create CT (top-right button)

2. **General Tab**:
   - **CT ID**: Choose an available ID (e.g., 100)
   - **Hostname**: `meshmonitor`
   - **Unprivileged container**: ✓ Checked (recommended)
   - **Password**: Set a root password
   - **SSH public key**: (optional)

3. **Template Tab**:
   - **Storage**: Your template storage
   - **Template**: Select `meshmonitor-<version>-amd64.tar.gz`

4. **Disks Tab**:
   - **Storage**: Choose your storage (e.g., `local-lvm`)
   - **Disk size**: `4 GiB` (minimum), `8 GiB` (recommended). A fresh container uses about 1.5 GB; an update that builds (development mode, or a release with no matching pre-built runtime) needs about 0.6 GB more while it runs, and your database and update backups grow from there. Stable and release-candidate updates install a pre-built runtime instead and need about 0.5 GB more while they run (see [Disk Use During Updates](#disk-use-during-updates)).

5. **CPU Tab**:
   - **Cores**: `2` (recommended)

6. **Memory Tab**:
   - **Memory (MiB)**: `2048` (recommended)
   - **Swap (MiB)**: `1024` (recommended — needed when an update builds: development mode, or a release with no matching pre-built runtime)

7. **Network Tab**:
   - **Name**: `eth0`
   - **Bridge**: `vmbr0` (your network bridge)
   - **IPv4**: DHCP or Static IP
   - **IPv6**: DHCP or Static IP (optional)
   - **Firewall**: ✓ Checked (optional)

8. **DNS Tab**:
   - Use host settings (default)

9. **Confirm Tab**:
   - Review settings
   - ✓ **Start after created** (recommended)
   - Click **Finish**

#### Via Command Line:

```bash
# Create container (replace <version> and <storage> with actual values)
pct create 100 local:vztmpl/meshmonitor-<version>-amd64.tar.gz \
  --hostname meshmonitor \
  --cores 2 \
  --memory 2048 \
  --swap 1024 \
  --net0 name=eth0,bridge=vmbr0,ip=dhcp \
  --storage <storage> \
  --rootfs <storage>:10 \
  --unprivileged 1 \
  --features nesting=1 \
  --onboot 1

# Start container
pct start 100
```

### Step 4: Post-Install Setup

Enter the container:

```bash
pct enter 100  # Replace 100 with your container ID
```

Run the post-install script:

```bash
bash /opt/meshmonitor/lxc/proxmox/post-install.sh
```

This script:
- Sets `ALLOWED_ORIGINS` in `meshmonitor.env` with your container's actual IP
- Populates `meshmonitor.env` from the documented example file
- Adds `/usr/local/bin` to PATH for `meshmonitor-update`
- Prints the web UI URL, default login, and update instructions

### Step 5: Access Web UI

1. The post-install script prints your URL — open it in a browser:
   ```
   http://CONTAINER-IP:3001
   ```

2. Log in with default credentials:
   - **Username**: `admin`
   - **Password**: `changeme`
   - Change your password immediately after first login

3. Add your node:
   - On the dashboard, click **+** next to the **Sources** header
   - Pick the source type, enter your node's IP address and port, and save

## Configuration

### Environment Variables

All configuration is done via `/etc/meshmonitor/meshmonitor.env`. The post-install script
populates this from `meshmonitor.env.example` with `ALLOWED_ORIGINS` pre-set to your
container's IP. Edit it to customize further:

```bash
nano /etc/meshmonitor/meshmonitor.env
```

**Key settings:**

```bash
# CORS — set to your container's IP (post-install.sh sets this automatically)
ALLOWED_ORIGINS=http://CONTAINER-IP:3001

# Optional - Server
PORT=3001
NODE_ENV=production
BASE_URL=/

# Optional - Database
DATABASE_PATH=/data/meshmonitor.db

# Optional - Security
SESSION_SECRET=your-random-secret-here
COOKIE_SECURE=false
COOKIE_SAMESITE=lax

# Optional - Notifications
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
VAPID_SUBJECT=mailto:your@email.com

# Optional - SSO/OIDC
OIDC_ISSUER=
OIDC_CLIENT_ID=
OIDC_CLIENT_SECRET=

# Optional - Logging
ACCESS_LOG_ENABLED=false
ACCESS_LOG_PATH=/data/logs/access.log
ACCESS_LOG_FORMAT=combined
```

See `/etc/meshmonitor/meshmonitor.env.example` for the full documented list of options.

### Applying Configuration Changes

After editing `/etc/meshmonitor/meshmonitor.env`:

```bash
systemctl restart meshmonitor
systemctl restart meshmonitor-apprise
```

### Data Directory

All persistent data is stored in `/data`:

```
/data/
├── meshmonitor.db          # SQLite database
├── apprise-config/         # Notification configurations
├── scripts/                # Deployment scripts
├── logs/                   # Application logs
└── system-backups/         # System backup files
```

## Network Setup

### Port Forwarding

MeshMonitor listens on port 3001 by default (configurable via the `PORT` environment variable in `/etc/meshmonitor/meshmonitor.env`).

**To access from outside Proxmox**:

1. Configure Proxmox firewall rules to allow port 3001
2. Or use port forwarding on your router

**Note**: Unlike Docker deployments which map `8080:3001`, LXC containers have no port
mapping layer — the app runs directly on port 3001.

### Virtual Node Discovery

The container sits on your LAN, so MeshMonitor announces each Meshtastic Virtual Node over mDNS with no setup, and the Meshtastic app lists it as your source name followed by **(MM Virtual Node)**. If the Proxmox firewall is on for the container, allow UDP port 5353. To turn discovery off, add `MDNS_ANNOUNCE=false` to `/etc/meshmonitor/meshmonitor.env` and run `systemctl restart meshmonitor`. See [Network discovery](/configuration/virtual-node#network-discovery).

### Static IP Configuration

To assign a static IP via Proxmox web UI:
- Container → Network → Edit → IPv4: Static
- Set IP/CIDR and Gateway

Or via command line on the Proxmox host:
```bash
pct set 100 --net0 name=eth0,bridge=vmbr0,ip=192.168.1.50/24,gw=192.168.1.1
```

## Backup and Restore

### Automated Backup via meshmonitor-update

`meshmonitor-update` creates a backup before every update automatically. Backups are
stored at `/var/backups/meshmonitor/` by default and include `/data/`,
`meshmonitor.env`, and systemd service files. If an update fails and the updater
restores the previous version by itself, its log
(`meshmonitor-update-recovery-<time>.log`) is written to the same folder.

The updater keeps the last 5 backups. To keep a different number, set `BACKUP_KEEP`
(1–50) on one run; the value is saved for later runs:

```bash
BACKUP_KEEP=2 meshmonitor-update
```

Before each backup the updater prints the size of the data it will back up and the
free space in the backup folder, and warns if the backup may not fit. On small disks,
keep fewer backups, point the backup folder at an external mount
(`meshmonitor-update -c` asks again), or rely on Proxmox's own `vzdump` backups.

### Disk Use During Updates

The running app needs only the built files and its production dependencies. The
template ships without the build tools, and `meshmonitor-update` removes them again
after each build, along with the npm and build caches. An update that builds
(development mode, or a release with no matching pre-built runtime) reinstalls them,
so expect disk use to rise by about 0.6 GB for the length of the update (measured on 4.18.1-rc7: dependencies plus the npm cache).
An update from a pre-built runtime unpacks the new runtime beside the old one and keeps
the download until the new version is healthy: about 0.5 GB more while it runs
(measured on 4.18.2: 440 MB runtime plus the 75 MB download).

### Manual Backup

```bash
# Inside container
tar czf /tmp/meshmonitor-backup.tar.gz /data /etc/meshmonitor
```

```bash
# Copy to Proxmox host
pct pull 100 /tmp/meshmonitor-backup.tar.gz ./meshmonitor-backup.tar.gz
```

### Proxmox Snapshot

```bash
# On Proxmox host
pct snapshot 100 pre-update --description "Before update"
```

### Proxmox Backup

```bash
# On Proxmox host
vzdump 100 --storage local --compress gzip --mode snapshot
```

## Troubleshooting

### Service Status

Check service status:

```bash
systemctl status meshmonitor
systemctl status meshmonitor-apprise
```

### View Logs

Real-time logs:

```bash
# MeshMonitor application logs
journalctl -u meshmonitor -f

# Apprise notification logs
journalctl -u meshmonitor-apprise -f

# All MeshMonitor logs
journalctl -t meshmonitor -f
```

Historical logs:

```bash
# Last 100 lines
journalctl -u meshmonitor -n 100

# Since specific time
journalctl -u meshmonitor --since "1 hour ago"

# Filter by priority
journalctl -u meshmonitor -p err
```

### Common Issues

#### Service Won't Start

**Check file permissions**:
```bash
ls -la /data
chown -R meshmonitor:meshmonitor /data
```

**Check systemd service**:
```bash
systemctl cat meshmonitor
systemd-analyze verify meshmonitor.service
```

#### Network Interface DOWN / No IP Address

If `ip addr show` shows `eth0` as `state DOWN` with no IP address, the container's networking service may not be running.

**Check networking service**:
```bash
systemctl status networking
```

**Manually bring up the interface**:
```bash
ifup eth0
```

**Verify DHCP client is installed** (required for `ip=dhcp` configuration):
```bash
which dhclient
```

If `dhclient` is missing, the container was built from an older template before the networking fix. Download the latest template from the [releases page](https://github.com/yeraze/meshmonitor/releases) and recreate the container.

**Verify Proxmox wrote the interface config**:
```bash
ls /etc/network/interfaces.d/
cat /etc/network/interfaces
```

You should see an entry for `eth0` with either `dhcp` or a static IP. If `/etc/network/interfaces.d/` is empty, check your Proxmox container network settings in the web UI.

#### Cannot Connect to Meshtastic Node

Check the source's host and port in the web UI: open the **Sources** sidebar on the dashboard and edit the source.

**Test network connectivity**:
```bash
# Inside container
ping YOUR-NODE-IP

# Test TCP connection to Meshtastic node
curl -s --connect-timeout 5 telnet://YOUR-NODE-IP:4403 || echo "Connection failed"
```

**Check firewall**:
```bash
# On Proxmox host
pct config 100 | grep firewall
```

#### Web UI Not Accessible

**Check service is running**:
```bash
systemctl status meshmonitor
ss -tln | grep 3001
```

**Check from Proxmox host**:
```bash
curl http://CONTAINER-IP:3001
```

**Verify ALLOWED_ORIGINS is set correctly**:
```bash
grep ALLOWED_ORIGINS /etc/meshmonitor/meshmonitor.env
# Should show: ALLOWED_ORIGINS=http://CONTAINER-IP:3001
# If missing, run: bash /opt/meshmonitor/lxc/proxmox/post-install.sh
```

**Verify network configuration**:
```bash
ip addr show
ip route show
```

#### Native Module Crash on Startup

If MeshMonitor fails to start after a fresh deployment with errors related to `better-sqlite3`, the pre-built native binary may not be compatible with your LXC container's platform. Rebuild it from source:

```bash
systemctl stop meshmonitor
apt update
apt install -y build-essential python3 make g++
cd /opt/meshmonitor
npm rebuild better-sqlite3 --build-from-source
systemctl start meshmonitor
```

Verify it's running:
```bash
systemctl status meshmonitor --no-pager -l
```

#### Database Locked Errors

**Check for stale processes**:
```bash
ps aux | grep node
lsof /data/meshmonitor.db
```

**Restart services**:
```bash
systemctl restart meshmonitor
```

#### meshmonitor-update Not Found After Self-Install

If `meshmonitor-update` is not found after running the self-install:

```bash
source /root/.bashrc
# or open a new shell
```

`/usr/local/bin` is not in Debian's minimal default PATH. The self-install adds it
to `/root/.bashrc` automatically, but the current shell session needs to be reloaded.

### Performance Issues

**Check resource usage**:
```bash
# CPU and memory
top

# Database size
du -sh /data/meshmonitor.db
```

**Increase container resources** (on Proxmox host):
```bash
pct set 100 --cores 4
pct set 100 --memory 4096
pct set 100 --swap 1024
```

#### Update memory

Stable and release-candidate updates install a pre-built runtime and need none
of this. When an update builds (development mode, or a release with no
matching pre-built runtime), `meshmonitor-update` builds the app in three steps
with very different memory needs (each step alone):

| Step | What it does | Peak memory |
|---|---|---|
| Type check (`tsc`) | Checks types only, writes no files | ~4.0 GB (needs a Node heap over 3 GB) |
| Client (`vite build`) | Builds the web UI | ~1.1 GB |
| Server (`tsc -p tsconfig.server.json`) | Builds the server | ~2.1 GB (needs a Node heap over 1.5 GB) |

Before it stops anything, the updater adds up the memory the build can use —
free RAM, free swap, and what MeshMonitor gives back when it is stopped — and
picks a build:

- **About 4.25 GB or more → full build** (type check, client, server).
- **About 2.3 GB or more → lean build**: the type check is skipped. It writes
  no files and upstream CI runs it on every commit, so the app is the same.
  The recommended 2 GB RAM + 1 GB swap usually gets a lean build.
- **Less → the update refuses**, with MeshMonitor still running, and asks for
  more RAM or swap (`pct set <ctid> --memory … --swap …`).

If the type check still runs out of memory during a full build, the updater
carries on with a lean build instead of failing. If the server build hits
Node's heap limit (exit 134), it is retried once with a larger Node heap sized
to the memory that is free (at most 4 GB), if that gives at least 256 MB more;
otherwise, or if the machine itself runs out of memory (exit 137), it stops
with a message asking for more RAM or swap. Automatic recovery
always builds lean, with the same retry. Overrides, if you know better:

```bash
BUILD_MODE=lean meshmonitor-update        # always skip the type check
BUILD_MODE=full meshmonitor-update        # always run it
HEAP_TYPECHECK=4608 meshmonitor-update    # Node heap for the type check (MB, default 4096)
HEAP_SERVER=2560 meshmonitor-update       # Node heap for npm ci, the client and the server build (MB, default 2048)
```

## Updating

Templates built from v4.12.0+ are git-native from first boot. Two update paths are available:

### In-place update (recommended)

Run inside the container — no template redownload, no data migration, minimal downtime:

```bash
# First run — self-installs to /usr/local/bin:
bash /opt/meshmonitor/lxc/meshmonitor-update

# All subsequent runs:
meshmonitor-update

# Useful flags:
meshmonitor-update -s    # check current vs available version
meshmonitor-update -n    # dry run — preview what would change
meshmonitor-update -h    # see all options
```

Run it as root, or as a user with `sudo` rights: it restarts itself with `sudo`.

The first run asks for the script configuration (see
[Script configuration](#script-configuration)):
where to keep backups, and which updates you want — stable releases, release
candidates too, or development (`main`). New installs follow stable releases
unless you choose otherwise; existing ones keep what they follow. In git mode
(development, `main`) it fast-forwards the checkout to the latest `main`,
rebuilds the app, and restarts services in place; release mode is below. What to
expect:

- **It checks before stopping anything.** If tracked files in `/opt/meshmonitor`
  have local edits, it lists them and refuses, with MeshMonitor still running —
  move your changes out of the checkout (e.g. `git stash`) and run it again. A
  modified or conflicted `package-lock.json` is a generated file and is simply
  reset. It also refuses when there isn't enough memory to build (see
  [Update memory](#update-memory)).
- **Dependencies are installed with `npm ci`**, exactly as `package-lock.json`
  pins them, so the checkout stays clean for the next update.
- **A failed update doesn't leave MeshMonitor down.** If anything fails while
  the services are stopped — the pull, the install, the build, or a Ctrl-C or
  dropped SSH session — the updater puts the previous version back (rebuilding
  it if needed) and restarts it. `/data` is not touched (the new version never
  started). The details go to `meshmonitor-update-recovery-<time>.log` in the
  backup folder.
- If the new version starts but doesn't respond, use `meshmonitor-update -r`
  (rollback from the backup taken at the start of the run).
- **It ends with a summary.** An update that installs something, and a
  rollback, finish with the service status and a summary: the running version
  and the latest upstream one, the backup folder and how many backups are
  kept, which updates you follow, and the updater's version. In release mode,
  a run with nothing new to install just says so (already on the latest
  release, or ahead of it). After
  a rollback, the latest-version line says that a plain `meshmonitor-update`
  would install that version again — if you rolled back because of a bad
  release, don't run one until a fixed release is out. `meshmonitor-update -s`
  shows the versions and the service states at any time, without changing
  anything.

### Release mode: update to releases without building

In git mode (development) the updater follows the latest commit on `main` and
builds it. In **release mode** (stable releases, or release candidates too) it
installs the newest GitHub release instead, from a pre-built
runtime that ships with each release (about 75 MB). There is no `npm ci` and no
build, so an update takes under a minute and needs none of the memory in
[Update memory](#update-memory).

```bash
UPDATE_CHANNEL=stable meshmonitor-update                          # latest full release
UPDATE_MODE=release UPDATE_CHANNEL=prerelease meshmonitor-update  # include release candidates
UPDATE_MODE=git meshmonitor-update                                # back to following main
```

Your choice is saved in `/etc/meshmonitor/update-config`, so later runs need only
`meshmonitor-update`.

- **Checked before anything stops.** The updater downloads the runtime, checks its
  SHA-256 checksum, and confirms it was built from that release and matches this
  container's CPU, C library and Node.js version. If anything doesn't match (for
  example, an ARM container or an older Node.js), it builds that release the usual
  way instead.
- **Never moves backwards.** If the container is already on that release, the
  updater says so and stops. If the container is newer than the release (for
  example, it followed `main` before), the updater also stops and waits for a newer
  release.
- **Recovery needs no build.** The old runtime is set aside during the update. If
  the update fails before the new version starts, the updater puts the old runtime
  back and restarts it.

### The updater updates itself

When the version an update is about to install ships a newer
`meshmonitor-update` (a higher `UPDATER_VERSION` in the script), the copy in
`/usr/local/bin` replaces itself, keeps the old one as
`/usr/local/bin/meshmonitor-update.prev`, and carries on with the new one. This
happens before anything is stopped, in both modes, and also when the app is
already up to date. A copy run from anywhere else (for example
`bash /opt/meshmonitor/lxc/meshmonitor-update`) never replaces the installed
copy.

Before MeshMonitor 4.18.3 there was no `UPDATER_VERSION`. If you are updating
from one of those, copy the new updater over the old one **once**, after an
update has brought `/opt/meshmonitor` to 4.18.3 or later:

```bash
meshmonitor-update     # brings /opt/meshmonitor up to date
cp /opt/meshmonitor/lxc/meshmonitor-update /usr/local/bin/meshmonitor-update
```

### Script configuration

The updater asks for its configuration — the backup directory, and which
updates you want — on its first run, when a newer updater has a new question,
and after `meshmonitor-update -c`. Your saved choices are offered as the
defaults; no answer within 30 seconds takes the default (90 seconds for the
backup directory on the very first run). Runs with no one to answer (cron, a
systemd timer, `-y`, `-n`, no terminal) never wait: they use the saved answers
or the defaults, and the script configuration stays due for the next run on a
terminal. A rollback (`-r`) or backup list (`-l`) doesn't stop for the "which updates"
question. Values given on the command line (`UPDATE_MODE`, `UPDATE_CHANNEL`)
answer the update choice and are saved; `UPDATE_CHANNEL` on its own means
release mode.

New installs follow stable releases. Installs that follow `main` today stay on
`main`. Earlier updaters wrote `UPDATE_MODE=git` into
`/etc/meshmonitor/update-config` on their own, as a default, so an install can
follow `main` without anyone having chosen it. On a terminal, the updater asks
such an install once which updates to follow, with `main` as the default answer.
A run that doesn't ask (cron, `-y`, `-r`, `-l`) stays on `main`. To move to
stable releases, answer 1 (stable releases), or run this once:

```bash
UPDATE_CHANNEL=stable meshmonitor-update
```

After the switch, an install already ahead of the latest stable release waits
for the next one.

### Full template swap (alternative)

Use when major OS or Node.js version changes ship, or on containers with limited
resources where the npm build is impractical.

`lxc/update.sh` automates the destroy-and-recreate flow on the Proxmox host:

```bash
# Fetch the script:
wget https://raw.githubusercontent.com/Yeraze/meshmonitor/main/lxc/update.sh
chmod +x update.sh

# Update CT 100 to the latest release (auto-detected):
./update.sh --ctid 100

# Or pin a specific version:
./update.sh --ctid 100 --version 4.12.0

# Non-interactive (e.g. cron):
./update.sh --ctid 100 --yes
```

The script:

- Reads cores/memory/swap/storage/bridge/rootfs size from the existing CT.
- Takes a Proxmox snapshot (best-effort) and writes file backups of `/data` and `/etc/meshmonitor` to `/root/meshmonitor-lxc-backups/`.
- Preserves the current static IP/gateway by default.
- Restarts the MeshMonitor systemd services after the rebuild.

See `./update.sh --help` for all options.

### Manual Update Process

If you prefer to run each step yourself:

1. **Create snapshot** before updating:
   ```bash
   pct snapshot 100 before-update
   ```

2. **Download new template** into Proxmox's template cache:
   ```bash
   wget -O /var/lib/vz/template/cache/meshmonitor-<version>-amd64.tar.gz \
     https://github.com/Yeraze/meshmonitor/releases/download/v<version>/meshmonitor-<version>-amd64.tar.gz
   ```

3. **Back up data and env**:
   ```bash
   pct exec 100 -- tar czf /tmp/meshmonitor-data.tar.gz /data /etc/meshmonitor
   pct pull 100 /tmp/meshmonitor-data.tar.gz ./meshmonitor-data.tar.gz
   ```

4. **Note the current network config**:
   ```bash
   pct config 100 | grep net0
   ```

5. **Stop and destroy** the old container:
   ```bash
   pct stop 100
   pct destroy 100
   ```

6. **Create the new container** from the updated template (re-use the IP from step 4).

7. **Restore data and env**:
   ```bash
   pct push 100 ./meshmonitor-data.tar.gz /tmp/meshmonitor-data.tar.gz
   pct exec 100 -- tar xzf /tmp/meshmonitor-data.tar.gz -C /
   pct exec 100 -- rm /tmp/meshmonitor-data.tar.gz
   pct exec 100 -- chown -R meshmonitor:meshmonitor /data
   ```

8. **Run post-install and restart services**:
   ```bash
   pct exec 100 -- bash /opt/meshmonitor/lxc/proxmox/post-install.sh
   pct exec 100 -- systemctl restart meshmonitor meshmonitor-apprise
   pct exec 100 -- systemctl status meshmonitor --no-pager
   ```

## Limitations

### Feature Limitations

- ✅ **In-place upgrade**: `meshmonitor-update` handles updates from v4.12.0+ templates
- ❌ **Single architecture**: amd64/x86_64 only (no ARM support yet)
- ❌ **Community support**: LXC is best-effort, Docker is primary

### Deployment Considerations

- Templates prior to v4.12.0 had no `.git` and required `migrate-to-git.sh` before `meshmonitor-update` could be used. See the [migration guide](https://gist.github.com/BeerMan81/06c562c32582b14ab7437dfb2ad8cbd0).
- Data and env are preserved across full template swap updates via file backup + restore
- Some Docker-specific features may not be available

### Supported Features

- ✅ Core functionality (node monitoring, messaging, telemetry)
- ✅ Web push notifications
- ✅ Apprise notification integrations
- ✅ System backups and restore
- ✅ OIDC/SSO authentication
- ✅ API access
- ✅ Virtual node for mobile apps

## Additional Resources

- **Main Documentation**: [Getting Started Guide](https://meshmonitor.org/getting-started)
- **Configuration Guide**: [Production Deployment](https://meshmonitor.org/configuration/production)
- **Docker Deployment**: [Deployment Guide](https://github.com/Yeraze/meshmonitor/blob/main/docs/deployment/DEPLOYMENT_GUIDE.md)
- **GitHub**: [MeshMonitor Repository](https://github.com/yeraze/meshmonitor)
- **Issues**: [Report Problems](https://github.com/yeraze/meshmonitor/issues)

## Getting Help

If you encounter issues:

1. Check this troubleshooting guide
2. Review the [main documentation](https://meshmonitor.org/getting-started)
3. Search [existing issues](https://github.com/yeraze/meshmonitor/issues)
4. Ask in [Discussions](https://github.com/yeraze/meshmonitor/discussions)
5. Create a [new issue](https://github.com/yeraze/meshmonitor/issues/new) with:
   - LXC container configuration
   - Service logs (`journalctl -u meshmonitor`)
   - Environment configuration (redact sensitive data)
   - Steps to reproduce the problem
