---
title: User Scripts Gallery – Auto Responder Scripts for Meshtastic & MeshCore
description: Free community Auto Responder scripts for MeshMonitor, listed by author. Weather and earthquake alerts, satellite passes, AI chat, BBS, Home Assistant and Discord bridges for Meshtastic and MeshCore meshes, in Python, JavaScript and shell.
head:
  - - link
    - rel: canonical
      href: https://meshmonitor.org/user-scripts.html
  - - meta
    - name: keywords
      content: MeshMonitor, user scripts, auto responder scripts, Meshtastic bot, Meshtastic scripts, MeshCore bot, mesh network automation, LoRa, Python, JavaScript, shell
  - - meta
    - property: og:type
      content: website
  - - meta
    - property: og:url
      content: https://meshmonitor.org/user-scripts.html
  - - meta
    - property: og:title
      content: MeshMonitor User Scripts Gallery
  - - meta
    - property: og:description
      content: Community Auto Responder scripts for Meshtastic and MeshCore meshes, listed by author, with links to each author's GitHub.
  - - meta
    - property: og:image
      content: https://meshmonitor.org/images/logo.png
  - - meta
    - name: twitter:card
      content: summary
  - - meta
    - name: twitter:title
      content: MeshMonitor User Scripts Gallery
  - - meta
    - name: twitter:description
      content: Community Auto Responder scripts for Meshtastic and MeshCore meshes, listed by author.
---

# MeshMonitor User Scripts Gallery

The User Scripts Gallery is a collection of free, community-written **Auto Responder scripts** for [MeshMonitor](/), the self-hosted dashboard for **Meshtastic** and **MeshCore** mesh networks. A script runs when a message matches a trigger (or on a timer) and replies over the mesh. Scripts here cover weather and earthquake alerts, satellite passes and launches, AI chat bridges, a mesh BBS and mail, Home Assistant and Discord bridges, network health checks and more. They are written in Python, JavaScript or shell, and every script is credited to its author, with a link to the author's GitHub profile.

::: tip Before you install one
A script replies over the mesh under your node's name. Read [Bot, Script and Add-on Etiquette](/features/bot-etiquette) first: use a bot channel, room or DMs rather than the public channel, keep replies short, and check with your local mesh group. If your mesh has no channel for alerts or bots yet, [set one up](/features/bot-etiquette#set-up-a-channel) with your group.
:::

::: tip Want to submit your script?
Have you created a useful Auto Responder script? We'd love to feature it! **[File an issue on GitHub](https://github.com/yeraze/meshmonitor/issues/new?title=User%20Script%20Submission&body=Please%20add%20my%20Auto%20Responder%20script%20to%20the%20User%20Scripts%20Gallery%3A%0A%0A**Script%20Name**%3A%20%0A**Description**%3A%20%0A**Language**%20(Python%2FJavaScript%2FShell)%3A%20%0A**Tags**%20(comma-separated)%3A%20%0A**Example%20Trigger**%3A%20%0A**Requirements**%3A%20%0A**Where%20it%20should%20run**%20(DM%2C%20bot%20channel%2C%20room)%3A%20%0A**GitHub%20Link%20or%20Gist**%3A%20%0A%0A-%20%5B%20%5D%20My%20script%20meets%20the%20script%20requirements%20in%20Bot%20and%20Script%20Etiquette%3A%20https%3A%2F%2Fmeshmonitor.org%2Ffeatures%2Fbot-etiquette.html%23script-requirements%0A%0A%5BPaste%20your%20script%20code%20here%20or%20link%20to%20it%5D)** to request your script be added to the gallery.
:::

## Browse Scripts

Search and filter by language, tag or author, read each script's details and code, and copy or download it.

<UserScriptsGallery />

## Scripts by Author

Every script in the gallery, grouped by the person who wrote it. Each author name links to their GitHub profile, and each script name links to its source code.

<UserScriptsByAuthor />

## About User Scripts

User Scripts are custom scripts that integrate with MeshMonitor's Auto Responder feature. They can be written in:

- **Python** - Full-featured scripts with access to Python's extensive ecosystem
- **JavaScript/Node.js** - Modern JavaScript with Node.js APIs
- **Shell** - Simple shell scripts for quick automation

### What Scripts Can Do

- Respond to messages with custom logic
- Extract parameters from trigger patterns
- Call external APIs (weather, data, etc.)
- Perform system operations
- Return single or multiple responses
- Access environment variables and message context

## Guidelines for Submission

When submitting a script for the gallery, please provide:

1. **Script Name**: A clear, descriptive name
2. **Icon** (optional): An emoji or Unicode character to represent your script (e.g., 🌤️, 🤖, 📋)
3. **Description**: What the script does and its use case
4. **Language**: Python, JavaScript, or Shell
5. **Tags**: Relevant categories (e.g., "Weather", "API", "System", "Example")
6. **Example Trigger**: The trigger pattern(s) used with the script
7. **Requirements**: Any dependencies, API keys, or environment variables needed (can be a list)
8. **Code**: The complete script code (via GitHub link, Gist, or paste)
9. **Source Location**:
   - If in main repo: Script will be added to `examples/auto-responder-scripts/`
   - If in external repo: Provide GitHub path in format `USERNAME/repo/path/to/script.py` or `USERNAME/repo/branch/path/to/script.py`
10. **Mesh etiquette**: Confirm the script meets the [script requirements](/features/bot-etiquette#script-requirements): it sends only when run, keeps replies short, stays quiet on errors, keeps private data off the mesh, and its description says where it should run (a DM, a bot channel or a room) and how often.

New scripts that don't meet the [script requirements](/features/bot-etiquette#script-requirements) aren't added to the gallery. For scripts already listed, they are recommendations.

### Script Metadata (mm_meta)

We recommend including a `mm_meta:` block in your script for enhanced display in the MeshMonitor UI:

```python
#!/usr/bin/env python3
# mm_meta:
#   name: My Script Name
#   emoji: 🔧
#   language: Python
```

Scripts with metadata display their name and emoji in dropdowns instead of just the file path. See the [Auto Responder Scripting Guide](/developers/auto-responder-scripting#script-metadata-mm-meta) for details.

### Script Requirements

All scripts must:

- Be located in `/data/scripts/` directory
- Have a supported extension: `.js`, `.mjs`, `.py`, or `.sh`
- Output valid JSON to stdout with a `response` field (or `responses` array)
- Complete within 30 seconds (timeout)
- Be executable (`chmod +x`)
- Meet the [mesh etiquette requirements](/features/bot-etiquette#script-requirements) (required for new submissions, recommended for scripts already listed): send only when run, short replies, quiet on errors, no private data on the mesh

### Output Format

Scripts must output JSON to stdout:

**Single Response:**
```json
{
  "response": "Your response text here (max 200 chars)"
}
```

**Multiple Responses:**
```json
{
  "responses": [
    "First message (max 200 chars)",
    "Second message (max 200 chars)"
  ]
}
```

## Getting Started

1. **Choose a script** from the gallery above
2. **View the source** to see the implementation
3. **Copy the script** to your local `./scripts/` directory
4. **Make it executable**: `chmod +x ./scripts/YourScript.py`
5. **Configure in MeshMonitor**:
   - Navigate to **Settings → Automation → Auto Responder**
   - Click **"Add Trigger"** to open a new trigger card
   - Set the trigger pattern (see script's example trigger)
   - Select **"Script"** as response type
   - Pick the script: `/data/scripts/YourScript.py`
   - Click **"Done"**, then **"Save"**
6. **Test your trigger** by sending a message matching the pattern

## Installing Dependencies

Scripts can use third-party **Python** and **Node.js** packages.

1. Add a manifest to the scripts directory (`$DATA_DIR/scripts`, default `/data/scripts`):
   - **Python** → `requirements.txt` (e.g. `requests==2.31.0`)
   - **Node** → `package.json` (with a `dependencies` block)
2. In MeshMonitor, open the **script-management** panel (Auto Responder settings) and click **Install / Update dependencies** (requires the `settings` write permission).

Packages are installed *next to your scripts* — Python into `python_packages/` (via `pip install --target`), Node into `node_modules/` — on the persisted data volume, so they **survive restarts and upgrades**. Running scripts pick them up automatically via `PYTHONPATH` / `NODE_PATH`; just `import`/`require` as usual.

::: warning Security & limitations
- Installing downloads and **runs third-party code**, and requires outbound internet access — so it's admin-only.
- The default Docker image is **Alpine/musl** and ships no compiler, so Python installs are **wheel-only**. Pure-Python packages and anything with a prebuilt musl wheel work; packages that must compile a C extension fail with a clear message unless you set `SCRIPT_DEPS_ALLOW_SOURCE_BUILD=true` (and provide build tools).
- The script dependency layer is isolated from MeshMonitor's bundled Apprise environment.
- On the desktop app this uses the system Python/Node and is best-effort.
:::

## Environment Variables

All scripts receive these environment variables:

- `MESSAGE`: Full message text received
- `FROM_NODE`: Sender's node number
- `FROM_SHORT_NAME`: Sender's short name (if known)
- `FROM_LONG_NAME`: Sender's long name (if known)
- `FROM_LAT`: Sender's latitude (if known)
- `FROM_LON`: Sender's longitude (if known)
- `MM_LAT`: MeshMonitor node's latitude (if known)
- `MM_LON`: MeshMonitor node's longitude (if known)
- `PACKET_ID`: Message packet ID
- `TRIGGER`: The trigger pattern that matched
- `PARAM_*`: Extracted parameters from trigger pattern (e.g., `PARAM_name`, `PARAM_location`)
- `TZ`: Server timezone (IANA timezone name)
- Every [Script Secret](/developers/auto-responder-scripting#script-secrets), under its own name

### API keys

Scripts do **not** see container variables whose names look like secrets (`*API_KEY*`, `*TOKEN*`, `*SECRET*`, `*PASSWORD*`), so an uploaded script can't read MeshMonitor's own keys. To give scripts an API key, an admin adds it in **Settings › Scripts › Script Secrets** (this needs `SESSION_SECRET` set in your environment). Each secret reaches **every** script as an environment variable of the same name, so read it with `os.environ["PIRATE_WEATHER_API_KEY"]` (Python) or `process.env.PIRATE_WEATHER_API_KEY` (Node.js). Only upload scripts you trust: any script can read every secret. See [Script Secrets](/developers/auto-responder-scripting#script-secrets).

## Source Code Location

Scripts can be hosted in two locations:

### Main Repository (examples/ directory)

Scripts added directly to the main MeshMonitor repository are stored in `examples/auto-responder-scripts/` and use the path format:
```
examples/auto-responder-scripts/YourScript.py
```

These scripts are rendered directly from the main repository.

### External User Repositories

Scripts hosted in external GitHub repositories use the path format:
```
USERNAME/repo/path/to/script.py
```

Or with a specific branch:
```
USERNAME/repo/branch/path/to/script.py
```

**Examples:**
- `username/meshmonitor_user-scripts/scripts/MyScript.py` (uses main branch)
- `username/meshmonitor_user-scripts/develop/scripts/MyScript.py` (uses develop branch)

External scripts are fetched from the external repository's raw GitHub URL. The system automatically detects whether a script is in the main repo (starts with `examples/`) or an external repo and handles fetching accordingly.

## Documentation

For detailed information on creating Auto Responder scripts, see:

- [Auto Responder Scripting Guide](/developers/auto-responder-scripting) - Complete developer documentation
- [Auto Responder](/features/automation-messages#auto-responder) - User-facing Auto Responder documentation
- [Example Scripts README](https://github.com/yeraze/meshmonitor/blob/main/examples/auto-responder-scripts/README.md) - Detailed examples and patterns

## Frequently Asked Questions

### What is a MeshMonitor user script?
A small program that MeshMonitor's Auto Responder runs when a mesh message matches a trigger, such as `weather {city}`. The script prints JSON, and MeshMonitor sends the reply back over the Meshtastic or MeshCore mesh. Timer triggers can also run scripts on a schedule.

### Which languages can I use?
Python, JavaScript (Node.js) and shell. Scripts live in `/data/scripts/` and need a `.py`, `.js`, `.mjs` or `.sh` extension.

### How do I install a script from the gallery?
Copy or download it from the gallery, put it in your scripts directory, make it executable, then add an Auto Responder trigger that uses it. See [Getting Started](#getting-started) above.

### How do I find scripts by a particular author?
Use the **Author** filter in the gallery, or the [Scripts by Author](#scripts-by-author) list on this page. Author names link to their GitHub profiles.

### How do I get my script listed?
[File an issue on GitHub](https://github.com/yeraze/meshmonitor/issues/new?title=User%20Script%20Submission) with the details in [Guidelines for Submission](#guidelines-for-submission).

## Join the Community

Creating useful scripts? You're helping to grow the MeshMonitor ecosystem! Connect with other developers:

- **GitHub**: [github.com/yeraze/meshmonitor](https://github.com/yeraze/meshmonitor)
- **Issues & Discussions**: Share your scripts and learn from others
- **Pull Requests**: Submit improvements to existing scripts

---

*Note: Scripts listed here are community-contributed. The MeshMonitor project does not endorse or guarantee the security or functionality of listed scripts. Always review code before using in production.*

