---
id: news-2026-12-07-flood-automations-off
title: 'Auto-Pathfinding and Auto Traceroute Are Now Off: Turn Them Back On Only If You Need Them'
date: '2026-12-07T18:00:00Z'
category: announcement
priority: high
minVersion: 4.18.3
tags: [meshcore, meshtastic, automation, mesh-health]
---

Starting with MeshMonitor 4.18.3, **MeshCore Auto-Pathfinding** and **Meshtastic Auto Traceroute** are switched **off** on every source when you upgrade. If you used either one, it will not run again until you go back and turn it on yourself.

## Why we did this

Both features send **floods**. A flood is a packet that every repeater in range sends again, so one request uses airtime across the whole mesh, not just between you and the node you asked about. Run on a timer against many nodes, that adds up fast:

- It slows everyone else's messages, because the channel is busy carrying your requests.
- It drains the batteries of repeaters that other people run, many of them on solar.
- On a busy mesh it reads as spam. Some regions now run firmware that drops this traffic on purpose.

We heard from mesh operators that these sweeps were part of what was draining their solar repeaters. Most users turned these features on once and forgot about them. We would rather each of you make that choice again, knowing the cost.

## What changes

- **Both features are off after the upgrade.** Your other settings for them (interval, filters, budget) stay as they were, but Auto Traceroute's interval resets to its default when you turn it back on.
- **Turning either one on now asks you to confirm.** A dialog explains that the feature causes a significant amount of flood traffic that can degrade the mesh, and asks whether you still want to enable it. Click **Enable anyway**, then **Save**.
- **The Automation pages now open with a warning** reminding you that the features there broadcast over the mesh and should be used responsibly.
- **Auto-Pathfinding shows its cost as you edit.** The settings show an estimate in floods per hour and per day, and the busiest hour, so you can see the effect of the interval and budget before you save. Auto-Pathfinding also stays inside a daily flood budget (default 12, at most 48).

## Before you turn them back on

Ask whether you need them. Passive traffic (adverts, messages, telemetry, neighbor info) and MQTT observers give you most of the same picture without sending anything. If you do turn one on:

- Use the longest interval that still meets your needs.
- Narrow the targets with the filters instead of sweeping every node.
- For Auto-Pathfinding, keep the daily budget low.

See [Automation](/features/automation) for how each feature works.
