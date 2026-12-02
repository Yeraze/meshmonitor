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
  - Migration 256 `user_preferences`: a per-user key/value store, global per user, deleted with the user. In system backup.
  - Migration 257 `notify_on_reply` on `user_notification_preferences`: opt-in push for replies to your own Meshtastic messages. Meshtastic `@!id` mentions use the existing `notifyOnMention`.
  - `GET/PUT/DELETE /api/user/preferences/:key`, the read-only Activity feed (`/api/sources/:id/activity`), and the `defaultLayout` / `offerWorkspaceBanner` settings.
- **Up to date with main:** rebased onto upstream `5b77284` as four commits (api, refactor, workspace, docs). The branch's migrations are 256/257, after upstream's 233–255. The Workspace follows the security fixes #6647–#6652: Server › Backup & maintenance, the global retention inputs and MeshCore key export are admins only, and changing or setting a password asks first because it revokes API tokens, as in Classic. MeshCore room and repeater passwords keep password managers out (#6673). Where upstream changed code the branch had extracted, the change was ported into the extracted hook. Workspace pages follow upstream's new models: Open-Meteo solar settings, MQTT bridge rewrite lists, per-source firmware channel, the room password label, and the repeaters-only map filter (now a Layers switch on both Workspace maps).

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

All at 6a79a51 (the code tip; the docs commit changes only docs), locally (CI is off on the fork); each of the four commits type-checks on its own:

- [x] `npm run lint:ci`: no in-repo FAIL (`design-scratch/` is git-excluded).
- [x] `tsc` client and server: exit 0.
- [x] Full Vitest with PostgreSQL 16 (5433) and MySQL 8.0 (3307) running: 47,086 tests, `numPendingTests` 0 (nothing skipped, so both backends ran). One failure, the Classic chrome snapshot, was only upstream's new version string; refreshed, and its file re-run passes.
- [x] `npm run build` + `npm run check:bundle-size`: exit 0.
- [x] `npm run test:workspace-e2e` (Playwright against every board): 398 passed (7.0 min).
- [ ] Manual pass with `docs/superpowers/workspace-manual-test.md` on a real node.

To try it:
1. Sign in, open the user menu and choose "Try the Workspace layout".
2. To go back, open You › Layout and pick Classic.
3. As an admin, Server › General has "Default layout for new users" and "Offer Workspace to Classic users".

## Known open

Nothing below blocks Classic users, and a Workspace user can switch to Classic for any of it.

**Upstream features the Workspace screens don't show yet** (they came in with the merge; Classic has them all):
- Send over MQTT with no radio (#4305): MQTT sources stay receive-only in the Workspace.
- Overview › Messages: no send composer, reply/react, delivery state or automation badge.
- Script Secrets (#6477), and the Open-Meteo calls-per-grid estimate table (the free-tier warning is there).
- Reports: Walkabout, Direct RF Contacts, Firmware Status. Coverage: imports and the walkabout view.
- Reticulum: the Notifications view and LXMF DM mute.
- MeshCore: remote OTA in the console, the room guest-password hint, and the MeshCore MQTT broker type in Add device.
- Node page: battery chemistry and estimate, Direct RF section, public-view coarse times. LoRa: the read-only transparent-mode row. Info: bootloader version.
- Security digest preview, the telemetry widget node picker, the MQTT direction badge, "Include replies", and per-source settings for anonymous viewers (#5156).
- Automation rule test: the "Sent by an automation" input, the airtime-cutoff note and AI-summary sample output.

**Carried from the earlier passes** (details in the final report):
- DM mark-read can post twice when a DM opens (KE).
- Browser Back out of settings drops queued edits; the in-app leave guard works (JP).
- Enter in the MeshCore ACL manager does nothing (JI).
- Reticulum rate history charts favourites only (JM).
- Activity counts up to 50 items as unseen on the first visit; there are no settings-sidebar change dots.
- Translation coverage leaves out `workspace.*` keys while the layout is opt-in (BI).
- Classic and server items listed as out of scope in `plans/2026-11-24-workspace-own-issues.md`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)

https://claude.ai/code/session_01XZBsd77K8LhKbcQtqcxWE6
