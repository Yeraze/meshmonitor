---
id: news-2026-12-07-flood-automations-off
title: 'Auto-Pathfinding Is Removed, and Auto Traceroute Is Now Off'
date: '2026-12-07T18:00:00Z'
category: announcement
priority: high
minVersion: 4.18.3
tags: [meshcore, meshtastic, automation, mesh-health]
---

MeshMonitor 4.18.3 makes two changes to automations that flood the mesh:

- **MeshCore Auto-Pathfinding is removed.**
- **Meshtastic Auto Traceroute is switched off** on every source when you upgrade. It stays available, but you have to turn it back on yourself.

## Why we removed Auto-Pathfinding

Auto-Pathfinding sent path-discovery requests and neighbor queries to your contacts on a timer. Each of those requests is a **flood**: every repeater that hears it sends it again, so one request uses airtime across the whole mesh.

In some areas that traffic was abused and flooded the network: the requests crowded out other traffic and drained repeaters that other people run, many of them on solar. MeshCore operators have been calling out this kind of automated request traffic as spam; see the community thread [Request packet spam update](https://www.reddit.com/r/meshcore/comments/1yepjr8/request_packet_spam_update/). Some regions now run firmware that drops it on purpose.

And it bought very little. MeshMonitor already learns the same paths and neighbor data **passively**, from normal mesh traffic and adverts, and from MQTT observers where your region has them. A feature with a real cost to everyone else and almost no benefit to you is not one we want to ship.

## What changes for you

- **Auto-Pathfinding is gone** from the MeshCore Automations page, along with its target filter. You do not need to do anything; nothing is sent in its place. Your saved settings stay in the database untouched, but nothing reads them.
- **The daily automatic-flood budget stays**, in its own **Automatic Flood Budget** section. It still caps the floods that other automations (neighbor polling, remote telemetry) may send to nodes with no known path. Default 12 per day, at most 48.
- **Auto Traceroute is off after the upgrade.** Its interval returns to the default when you turn it back on. Turning it on now opens a confirm that explains its flood traffic; click **Enable anyway**, then **Save**.
- **The Automation pages open with a warning** reminding you that the features there broadcast over the mesh and should be used responsibly.

## Before you turn Auto Traceroute back on

Ask whether you need it. Passive traffic gives you most of the picture without sending anything. If you do turn it on, use the longest interval that meets your needs and narrow the targets with its filters instead of tracing every node.

See [MeshCore paths](/features/meshcore-paths) and [Auto Traceroute](/features/automation-upkeep#auto-traceroute) for details.
