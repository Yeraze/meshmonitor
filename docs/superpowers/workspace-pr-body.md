# PR draft: Workspace layout (#6365)

Title: `feat(workspace): opt-in Workspace layout (#6365)`

Body (paste everything below the line):

---

## Summary

MeshMonitor shows one source at a time behind a row of tabs, with long console-style settings pages and a phone layout that is the desktop squeezed. This PR adds **Workspace**, an opt-in second layout: a device rail (Overview, then one square per device), one sidebar per device with its tools, channels and DMs, an Overview for everything that spans devices, You and Server for per-user and install-wide settings, and on phones a Home · DMs · Activity · You tab bar with sheets and push navigation.

Today's layout (Classic) is unchanged and stays the default. Users switch from the user menu ("Try the Workspace layout") or You › Layout. Admins can offer it with a banner, or make it the default for new users, in Server › General. Classic code was changed only by behaviour-preserving extraction into shared hooks, and no Classic test was edited to make it pass.

Design spec: `docs/superpowers/specs/2026-11-13-workspace-redesign-design.md`. Build decisions: `docs/superpowers/workspace-ledger.md`. Final report, with every pass and what is still open: `docs/superpowers/workspace-final-report.md`. Manual test guide: `docs/superpowers/workspace-manual-test.md`.

## Changes

- **Layout gate** (`src/workspace/LayoutGate.tsx`): picks Classic or Workspace per user from the `layout` preference, then the install's `defaultLayout`, then Classic. Classic users never download Workspace code (its own chunks).
- **Workspace UI** (`src/workspace/`): shell and rail, device switcher, chat (channels, DMs, message actions, search), maps and node pages, Overview (map and analysis, messages, telemetry, packets, reports, dashboard, automations, users, audit log), device settings on a shared settings kit with a radio save bar and review, You pages, Server pages, Add device, MeshCore (channels, rooms, contacts, repeater and room admin, region feed), Reticulum, and the phone layout.
- **Classic entry points** (`src/components/WorkspaceBanner/`): the user-menu item and the opt-in banner.
- **Shared extractions:** Classic logic the Workspace reuses moved into hooks and helpers (device config state and saves, message and node actions, the source form, map models, and others). Classic consumes the same code, so both layouts behave alike.
- **Backend (small, additive):**
  - Migration 263 `user_preferences`: a per-user key/value store, global per user, deleted with the user. In system backup.
  - Migration 264 `notify_on_reply` on `user_notification_preferences`: opt-in push for replies to your own Meshtastic messages. Meshtastic `@!id` mentions use the existing `notifyOnMention`.
  - `GET/PUT/DELETE /api/user/preferences/:key`, the read-only Activity feed (`/api/sources/:id/activity`), and the `defaultLayout` / `offerWorkspaceBanner` settings.
- **Up to date with main:** rebased onto upstream `cc23bcf` as four commits (api, refactor, workspace, docs), plus two on top: one with every Workspace parity fix since the approval, one with their docs. The branch's migrations are 262/263, after upstream's 233–261. The Workspace follows the security fixes #6647–#6652: Server › Backup & maintenance, the global retention inputs and MeshCore key export are admins only, and changing or setting a password asks first because it revokes API tokens, as in Classic. MeshCore room and repeater passwords keep password managers out (#6673). Where upstream changed code the branch had extracted, the change was ported into the extracted hook. Workspace pages follow upstream's new models: Open-Meteo solar settings, MQTT bridge rewrite lists, per-source firmware channel, the room password label, and the repeaters-only map filter (now a Layers switch on both Workspace maps).
- **Matched to upstream since the last rebase** (each calls the handler Classic calls; no new sender, timer or limit):
  - MeshCore remote admin: a guest or read-only login (#6682) says so, offers "Log in as admin" and turns the CLI, Settings and the ACL off; the read-only password row on the local and remote Access pages; the Telemetry Subscription card on repeaters and sensors (#6695); the room guest-password hint (#6407).
  - Automations: MeshCore Auto Welcome's flood advert switch and wait, and channels ticked by name (#6738, #6739); byte counters on both Auto Welcome messages (#6702); event-driven Auto Traceroute and the pick reason in its log (#6740); MeshCore's daily automatic-flood budget (#6748), on its own Automatic Flood Budget page since upstream removed Auto-Pathfinding (#6766); Auto Traceroute asks the mesh-impact confirm before it turns on, from its page or the overview switch (#6765); the rule test's "Sent by an automation" input, airtime-cutoff note and AI-summary sample.
  - Chat: Insert image (MCOimg and Pixel Paint, #6586/#6691) in every Meshtastic and MeshCore composer; Mark all as Read scrolls the open channel thread to newest (#6644); LXMF sends that hit an unknown destination or the rate limit say so (#6710).
  - Devices and Info: the MQTT overlap warnings after a bridge save or an Add device save (#5794 Phase 3); the MQTT direction and overlap badges on Server › Devices, from data already loaded (no poll of their own); the Virtual Node "Network discovery" line (#6010) and the bootloader version on Info.
  - Also: the MeshCore built-ins follow the Workspace's Meshtastic order (#6703's intent); Activity's first visit starts at zero unseen; Reticulum's rate charts say they show Dashboard favourites.

## Mesh impact checklist

1. **Airtime.** The Workspace adds no new transmission. Every control that sends already exists in Classic and calls the same handler. Each one shows a "Sends …" line computed from existing settings. Remote "Read from node" runs only on a button press, never on open. Activity, the health strip, Reports and the unified views read the database only. The repeaters-only switch is display-only.
2. **Spam.** There is one new notification path: push for replies to, and mentions of, your own node on Meshtastic. It is off by default, sends at most one push per incoming message, never fires for our own messages, and follows the existing mutes, the channel read check and the venue mute. It adds no automation triggers and no `dataEventEmitter` events. Confirms that transmit or destroy don't submit on Enter, and keyboard sends ignore key repeat.
3. **Timers.** The Workspace adds no scheduler and no interval. Settings saves call today's handlers, so persisted last-fire times (`lastAnnouncementTime`, automation fire state) behave as they do today. A test pins that a Workspace radio save writes no MeshMonitor setting, so `lastAnnouncementTime` stays as persisted (`b-set-d3-review.test.tsx`). No new polling: Workspace views share the shell's existing poll or read the query cache.

## Issues Resolved

Relates to #6365.

## Documentation Updates

- `docs/superpowers/` holds the spec, plans, ledger, final report and manual test guide.
- No user-facing docs change while the layout is opt-in. The VitePress page for the Workspace is a follow-up.

## Testing

All on the code gated as 6df9fa0, which the squashed parity commit holds unchanged, locally (CI is off on the fork); each commit also type-checks on its own:

- [x] `npm run lint:ci`: no in-repo FAIL (`design-scratch/` is git-excluded).
- [x] `tsc` client and server: exit 0.
- [x] Full Vitest with PostgreSQL 16 (5433) and MySQL 8.0 (3307) running: 47,901 tests, `numPendingTests` 0 (nothing skipped, so both backends ran). One failure, a known load flake in `meshcoreSettingsPages`, passed when its file was re-run alone.
- [x] `npm run build` + `npm run check:bundle-size`: exit 0.
- [x] `npm run test:workspace-e2e` (Playwright against every board): 398 passed (6.1 min; the first run had one page-load timeout in `reportsPhone`, which passed on re-run).
- [ ] Manual pass with `docs/superpowers/workspace-manual-test.md` on a real node.

To try it:
1. Sign in, open the user menu and choose "Try the Workspace layout".
2. To go back, open You › Layout and pick Classic.
3. As an admin, Server › General has "Default layout for new users" and "Offer Workspace to Classic users".

## Known open

Nothing below blocks Classic users, and a Workspace user can switch to Classic for any of it. Every item, with the reason it waits, is in the final report's "Finalize pass" (ruling LZ).

**Upstream features the Workspace screens don't show yet** (Classic has them all):
- Send over MQTT with no radio (#4305): MQTT sources stay receive-only in the Workspace.
- Overview › Messages: no send composer, reply/react, delivery state or automation badge.
- Script Secrets (#6477), and the Open-Meteo calls-per-grid estimate table (the free-tier warning is there).
- Reports: Walkabout, Direct RF Contacts, Firmware Status. Coverage: imports and the walkabout view.
- Reticulum: the Notifications view, LXMF DM mute, the destination type filter, starting a conversation, removing or deleting one, and blocking a destination (#6709, #6710, #6741, #6743).
- MeshCore: remote OTA in the console, the MeshCore MQTT broker type in Add device, the composer's + menu for sharing a contact (#6370).
- Node page: battery chemistry and estimate, Direct RF section, public-view coarse times. LoRa: the read-only transparent-mode row.
- Security digest preview, the telemetry widget node picker, "Include replies", and per-source settings for anonymous viewers (#5156).
- Mark all as Read scrolling the open chat from the DM inbox or the MeshCore sidebar (the channel thread does).

**Carried from the earlier passes** (details in the final report):
- DM mark-read can post twice when a DM opens (KE).
- Browser Back out of settings drops queued edits; the in-app leave guard works (JP).
- Enter in the MeshCore ACL manager does nothing (JI).
- There are no settings-sidebar change dots.
- Translation coverage leaves out `workspace.*` keys while the layout is opt-in (BI).
- Classic and server items listed as out of scope in `plans/2026-11-24-workspace-own-issues.md`.
- After a room login, Room Sync's switch doesn't flip back on until the room is reopened, in both layouts: `useMeshCore`'s room logins don't pass the server's `syncReenabled` flag on (#6673 put it on the repeater admin login). The server re-enables sync either way (LE).

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01XZBsd77K8LhKbcQtqcxWE6
