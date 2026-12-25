# Workspace Layout

The Workspace is a second layout for MeshMonitor. Classic keeps its tabs across the top and shows one source at a time. The Workspace puts your devices in a strip down the left side, with channels and direct messages in one sidebar, and it has its own phone layout with a tab bar.

Both layouts show the same data and use the same settings and permissions. Each user picks one. The Workspace is opt-in: Classic stays the default until you or an admin change it.

## Switch to the Workspace

Any of these works. All of them save a per-user `layout` preference, so the choice follows your account to other browsers.

- **User menu:** in Classic, open the user menu and choose **Try the Workspace layout**.
- **Banner:** if an admin turned it on, Classic shows a "Try the Workspace layout" banner to signed-in users who have not chosen a layout. **Try it** switches. **Not now** (or the close button) saves Classic as your choice, so a later change of the install default does not move you.
- **Admin default:** an admin can set **Default layout for new users** to Workspace. It applies to anyone who has not picked a layout. Anyone who has picked one keeps it.

The layout is resolved in this order: your own choice, then the install default, then Classic.

## Switch back to Classic

Open **You**, then **Layout**, and choose **Classic**. The page swaps at once, and your other browsers follow on their next load. You need to be signed in to change it.

Links work in both layouts. A Classic link opened in the Workspace redirects to the matching Workspace page, and the reverse holds too.

## Main areas

**Desktop (768 px and wider)**

- **Device strip (far left):** an Overview square, one square per device with an unread badge and a color, then (for admins) **Add device** and **Global Settings**, and your account square. Guests see a sign-in button in place of the account square.
- **Sidebar:** its content follows the page.
  - A Meshtastic device lists its tools (Map, Nodes, Dashboard, Automation, Configuration, Tools), its channels, and its direct-message conversations. Search Messages is at the top; press Cmd+K or Ctrl+K to open it.
  - MeshCore and Reticulum devices list their own tools, channels and conversations.
  - Rows show only what your permissions allow, with the same gates as Classic.
- **Overview:** the all-devices map, plus all-device Messages, Telemetry, Packets, Reports and Dashboard, and an "All devices · N of M connected" status line. Under **This MeshMonitor** sit install-wide tools such as Users and the audit log, shown by the same rules Classic uses.
- **Device settings:** each device has its own settings frame with a category list and search. Edits to a radio save through a review step.
- **Activity:** a feed of recent events on a Meshtastic or MeshCore device, with a bell and unseen count.
- **Server:** the install-wide settings Classic keeps under Global Settings: Devices, General, Notification services, Security & privacy, Backup & maintenance, Channel database, Scripts, Map & tiles, Embed, Background jobs, Integrations and Analytics. The list shows only the pages you may open.
- **You:** account (Sign-in & security, API token), Layout, Language & units, Appearance, Map, Notifications, and Help & about.

From 768 to 1023 px the sidebar is a drawer that opens over the page.

**Phone (narrower than 768 px)**

A bottom tab bar has four tabs: **Home**, **DMs**, **Activity** and **You**. Home opens the device in view, the last one you opened, or the Overview. DMs and Activity follow that device, or the first enabled device if you start on the Overview. Activity is available on Meshtastic and MeshCore devices where you can read messages. Switching devices uses a sheet. The layout updates live when you rotate or resize.

## Workspace display options

In **You > Layout**, under **In Workspace**:

| Option | Choices |
|--------|---------|
| Messages as | Rows (Slack-style, the default) or Bubbles |
| Hops, SNR and route | On hover or tap (default) or Always |

## What differs from Classic

- Devices live in the left strip instead of a source list, and channels and DMs share one sidebar.
- Settings that Classic keeps on one Settings page split into **Server** (install-wide) and **You** (yours).
- The packet monitor pops out into its own window without the shell.
- In a device's **Automation › Built-ins**, node pickers have a search box. Turning on a built-in that floods the mesh asks you to confirm, from the list switch as well as from the editor.
- Some pages still open Classic's own page inside the Workspace frame. They look and work as they do in Classic, minus the Classic header.
- The banner and the user-menu entry appear only in Classic.

## Anonymous and public views

Guests see the Workspace when it is the install default. They see the same devices, maps and data that Classic shows to anonymous viewers, with the same redaction. The Layout page appears with its controls off, and a guest cannot save a layout choice. On a phone, guests get Home and Login only; DMs, Activity and You need an account. The Classic banner never shows to guests. [Public-Instance Mode](/features/public-instance-mode) notices carry over.

## Admin settings

Under **Server > General** (admins only):

- **Default layout for new users:** Classic or Workspace. Changing it never moves the admin who changes it.
- **Offer Workspace to Classic users:** shows the banner once per user.
- **Who uses which:** the number of signed-in users in each layout over the last 30 days. Users with no saved choice count toward the install default.
