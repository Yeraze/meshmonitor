---
title: Bot, Script and Add-on Etiquette – Running Automations Responsibly on Meshtastic and MeshCore
description: How to run bots, auto responders, scripts and add-ons on a Meshtastic or MeshCore mesh without spamming it. Which channels and rooms to use, how often to send, the MeshMonitor settings that help, and why to check with your local mesh group first.
head:
  - - link
    - rel: canonical
      href: https://meshmonitor.org/features/bot-etiquette.html
  - - meta
    - name: keywords
      content: Meshtastic bot etiquette, MeshCore bot, MeshMonitor add-ons, mesh network spam, auto responder, LoRa airtime, mesh bot channel, MeshMonitor automation
  - - meta
    - property: og:title
      content: Bot, Script and Add-on Etiquette for Meshtastic and MeshCore
  - - meta
    - property: og:description
      content: Run bots, scripts and add-ons on a shared LoRa mesh without spamming it. Use the right channel or room, keep sends rare, and check with your local mesh group first.
---

# Bot, Script and Add-on Etiquette

MeshMonitor makes it easy to run bots: [Auto Acknowledge](/features/automation-messages#auto-acknowledge), the [Auto Responder](/features/automation-messages#auto-responder), [Auto Announce](/features/automation-messages#auto-announce), [Timer Triggers](/features/automation-triggers), the [Automation Engine](/features/automation-engine), the community [User Scripts](/user-scripts) and [Add-ons](/add-ons/). This page is about running them so the mesh stays useful for everyone else on it.

Every new script submitted to the User Scripts Gallery and every new add-on submitted to the Add-ons page must meet the [script requirements](#script-requirements) or [add-on requirements](#add-on-requirements) below. For scripts and add-ons already listed, they are recommendations: not all of them have been checked, so read what one does before you run it.

**In short:** ask your local mesh group first, put bots on a bot channel or room (never the default public channel, and set one up with your group if there isn't one), answer in a DM when you can, send as little as possible, and set a cooldown on everything.

## Why it matters

A LoRa mesh is a shared, slow radio channel. Only one node can transmit at a time in any area, and every message you send is repeated by the routers and repeaters that hear it.

- **Airtime is small and shared.** A Meshtastic LongFast channel carries a few hundred bytes per second for the whole mesh. A message that takes 3 hops is sent about 4 times.
- **A bot multiplies.** One reply is cheap. A reply to every "ping", from several bots, on a busy channel, all day, crowds out people's own messages and position updates.
- **It costs other people's batteries.** Solar repeaters and routers on hilltops spend their power repeating your bot's traffic.
- **Everyone sees it.** On the default public channel, every node in range shows your bot's messages, including people who never asked for them.

## Check with your local mesh group first

Before you turn on a bot that sends anything on a shared channel, ask the people who run your mesh. Most meshes have a Discord, a forum, a group chat or a regular meetup.

Ask them:

- **Is there a bot channel?** Many meshes have an agreed channel (or MeshCore hashtag channel) for bots and testing, so the main channel stays for people. For example, some meshes use `#testing` for pings and hop-count checks ("how many hops did that take?"), and `#bots` for weather, alerts and other bot replies. Use the names your mesh uses, not a guess, so people can find them.
- **Is there a room server for bots?** On MeshCore, a room server is a good home for a bot: people who want it join the room, and everyone else never hears it.
- **Are bots welcome at all?** Some meshes are near capacity and ask people not to run them, or ask for one shared bot instead of many.
- **Is someone already running this?** A second weather bot or a second "ping" responder only adds traffic. Join the existing one instead.
- **Are there local limits?** Some groups set hop limits, minimum intervals or quiet hours for automated messages.

Local rules come first. Where they differ from this page, follow your mesh.

## Use the right channel or room

| Where | Use it for bots? |
|-------|------------------|
| **Default public channel** (Meshtastic LongFast primary, MeshCore Public) | No. Never auto-reply or broadcast here unless your mesh says it's fine. |
| **Direct messages** | Yes, the best place. Only the person who asked receives the answer. |
| **An agreed bot or test channel** (for example `#testing` for pings and hop counts, `#bots` for weather and other bots) | Yes. People opt in by adding the channel. |
| **A MeshCore room server** | Yes. People opt in by joining the room. |
| **A private channel for your own nodes** | Yes, for testing and for alerts only you need. |

In MeshMonitor:

- **Auto Acknowledge** lets you choose which channels and DMs it answers. See [Channel Selection](/features/automation-messages#channel-selection).
- **Always Use Direct Message** answers a channel "ping" by DM, so the reply doesn't go to the whole channel. See [Always Use Direct Message](/features/automation-messages#always-use-direct-message).
- **Auto Responder** triggers each have their own channels.
- **Automation Engine** rules can be limited to some sources with a source filter, and their message actions pick the channel to send on.

## Set up a channel for alerts and bots {#set-up-a-channel}

If your mesh has no channel for automated messages yet, set one up with your local mesh group instead of falling back to the public channel. People who want the messages add the channel; everyone else never hears them.

- **Agree on the name first.** A channel only works if everyone uses the same name and key. Ask your mesh group before you create one, so you don't end up with three alert channels nobody else joined.
- **One channel per kind of traffic is plenty.** For example, `PublicAlert` for emergency, airspace and outage alerts, `weather` for weather, and `launches` for rocket launches. Several alert scripts can share one channel.
- **Meshtastic:** a node has 8 channel slots and a channel name is at most 11 characters (no `#` needed). Use the default key (`AQ==`) for a public channel anyone may join, or share a private key with your group. Turn off MQTT uplink for it unless your mesh wants its messages sent to MQTT.
- **MeshCore:** use a hashtag channel such as `#PublicAlert` or `#weather`. Its key comes from the name, so anyone who types the same name joins it. Names are case-sensitive: `#PublicAlert` and `#publicalert` are different channels.
- **Private alerts** that only you need, such as your own node's status, go on a private channel for your own nodes.

Every [script](#script-requirements) and [add-on](#add-on-requirements) should say in its README which channel it is meant for, and suggest setting one up.

## Send as little as possible

- **Answer only when asked.** A reply to a message someone sent costs one message. A timer that broadcasts all day costs one message every time, whether anyone is listening or not.
- **Keep broadcasts rare.** Auto Announce allows an interval of 3 to 24 hours; 6 to 12 hours is plenty for most meshes. A scheduled report once or twice a day is better than once an hour.
- **Keep replies short.** A reply that doesn't fit in one message is split into parts, and each part is a separate transmission. See [Long Replies on MeshCore](/features/automation-messages#meshcore-long-replies) and [on Meshtastic](/features/automation-messages#meshtastic-long-replies).
- **Keep replies local.** On Meshtastic, Auto Acknowledge's **Hop Limit** can keep a reply near your node. `0` means only nodes that hear you directly receive it. On MeshCore, prefer zero-hop adverts to flood adverts.
- **Don't forward everything.** Bridging a whole channel from MQTT, another source or another protocol onto RF can fill the mesh with traffic nobody on it asked for. Bridge one channel, filter it, and ask your mesh first.
- **Prefer passive data.** Show what your node already hears instead of asking other nodes for it. Traceroutes, telemetry requests and pings cost airtime on every node along the path.

## Use the safety settings

MeshMonitor has these built in. Leave them on.

- **Cooldowns.** Most Automation Engine triggers have a **Cooldown (seconds)** field. Set it on any rule that sends, preferably per node, so one person repeating a command can't make your bot flood the channel. **On a schedule** and **A system event** have no cooldown: keep a schedule's interval long, and be careful with what a system event sends. Some templates also set a rate limit for you. See [Cooldown applies to](/features/automation-engine-reference#cooldown-applies-to).
- **Maximum Number of Responses.** On a channel, Auto Acknowledge waits 5 to 30 seconds and stays quiet if enough other nodes already answered. See [Maximum Number of Responses](/features/automation-messages#auto-ack-max-responses).
- **Airtime cutoff.** On Meshtastic sources, built-in automations and Engine sends pause when Channel Utilization goes over the threshold (default 30%). Don't turn it off. See [Cutoff Airtime Utilization Threshold](/features/automation#airtime-cutoff).
- **Automated-message flag and loop protection.** Meshtastic messages MeshMonitor sends for an automation are flagged, and Auto Acknowledge and Auto Responder ignore flagged messages by default, so two bots can't answer each other forever. Keep **Respond to Automated Messages** off. See [Automated Messages Are Flagged](/features/automation#is-automation).
- **MeshCore flood limit.** Automated flood adverts are capped at one per hour per source. See [Automated flood limit](/features/meshcore#automated-flood-limit).

## Script requirements {#script-requirements}

[User Scripts](/user-scripts) can reply with anything: weather, AI chat, bridges, BBS menus. Every new script submitted to the gallery must meet these requirements. Scripts already listed, and any script you write for your own mesh, should too.

**A script must:**

1. **Send only when it is run.** It replies through its JSON output when its trigger, timer or automation runs it. It must not send on its own, run in a loop, or start background jobs that send later.
2. **Keep its output short.** Each reply fits in one message (200 characters or less). Use `responses` only when one reply can't carry the answer, keep that list short, and never send one message per node, item or line of a list.
3. **Stay quiet when it has nothing to say.** If it can't answer (an API is down, a lookup found nothing, the input was invalid), it prints `{"responses": []}`, which sends nothing, or one short reply to the person who asked. It never posts error messages, stack traces or debug output to the mesh. Errors and debug output go to stderr, not stdout: on MeshCore, a script's plain-text stdout is sent as a message.
4. **Never retry by sending.** It may retry an API call inside its 30-second limit, but it sends at most one set of replies per run.
5. **Not answer other bots.** It doesn't rely on **Respond to Automated Messages** being on, and it doesn't trigger itself or another bot.
6. **Keep private data off the mesh.** No API keys, tokens, passwords, exact home locations or other private details in its replies. Keys belong in [Script Secrets](/developers/auto-responder-scripting#script-secrets). Channel messages can be read by anyone with the channel key, and are often uploaded to public MQTT maps.
7. **Say how it should be set up.** Its description or README states:
   - what it sends, and roughly how long the replies are
   - where it should run: a DM, a bot channel or a room, and not the default public channel
   - that the operator should check with their local mesh group first, and [set up a channel](#set-up-a-channel) for its messages if their mesh doesn't have one
   - for a timer or scheduled script, the interval it is meant for (rare broadcasts, like [Auto Announce](/features/automation-messages#auto-announce)'s 3 to 24 hours)
   - that the operator should set a cooldown on its trigger
8. **Be careful with AI chat and bridges.** An AI reply must be cut to fit, and a bridge (Discord, Telegram, another mesh, MQTT) must forward only what was asked for, never a whole feed, onto the radio.

**Before you install any script,** read it. It runs on your server, and its replies go out under your node's name.

## Add-on requirements {#add-on-requirements}

[Add-ons](/add-ons/) are separate programs that work with MeshMonitor. A Virtual Node sidecar (like the AI Responder) acts as another client of your node and can send on the mesh. A REST API client (like a watch or desktop app) reads MeshMonitor's data, and some can send messages too. Every new add-on submitted to the Add-ons page must meet these requirements, and add-ons already listed should too.

**Every add-on must:**

1. **Say plainly whether it transmits.** Its README states whether it ever sends on the mesh, and if it does: what it sends, on which channels, how often, and what starts a send.
2. **Ask for the least access it needs.** An add-on that only reads asks for a read-only user's API token. One that sends asks only for the channels and permissions it uses, and its README lists them.
3. **Be gentle on the server.** Its README states what it polls and how often. It polls only while it's open or in use, and backs off when MeshMonitor is unreachable or returns an error.

**An add-on that sends on the mesh must also:**

4. **Send only when a person asks or a clear trigger fires.** A person tapping Send, or a message addressed to it (such as a command prefix). No sends just for starting up, reconnecting or polling.
5. **Not use the default public channel by default.** Out of the box it answers in DMs or on a channel the operator chooses. Its setup example must not point it at the primary channel (channel 0 on Meshtastic, Public on MeshCore). Its README tells operators to [ask their local mesh group](#check-with-your-local-mesh-group-first) which channel or room to use, and to [set one up](#set-up-a-channel) if their mesh doesn't have one.
6. **Limit itself.** It has a per-sender cooldown or rate limit, keeps replies short, and spaces out multi-part replies. Messages sent through the REST API share the web UI's per-minute message limit, but that limit protects the server, not the mesh, so an add-on needs its own.
7. **Not answer other bots or itself.** It ignores its own messages, and on Meshtastic it skips messages carrying the [automated-message flag](/features/automation#is-automation). It also sets that flag on its own automated sends where its library allows.
8. **Never retry by sending.** A failed send is reported to the person who asked or logged, not repeated in a loop. Reconnecting to MeshMonitor never resends old messages.
9. **Keep private data off the mesh.** The same rule as for scripts: no keys, tokens, passwords or private details in anything it sends.

Follow the same rules for any program you connect to MeshMonitor yourself, listed or not.

## Testing a new bot

1. Test on a **private channel** with only your own nodes, or by DM to your own second radio.
2. Check what it sends in the [Packet Monitor](/features/packet-monitor): how many messages, how long, how often.
3. Set its cooldown, or a long interval if it runs on a schedule, before you turn it on anywhere shared.
4. Tell your mesh group what it does, where it runs and how to reach you, then turn it on in the agreed channel or room.
5. Watch it for the first few days. If people find it noisy, turn it down or off.

## Being a good neighbour

- **Give your bot a recognisable name**, or say in its replies that it's a bot, so people know where the messages come from and who to ask.
- **Make it easy to stop.** Answer "stop" or "help", or tell people how to reach you.
- **Listen to complaints.** If someone says your bot is too noisy, they're probably right. Turn it down first and discuss later.
- **Turn it off when you're away.** A bot nobody is watching can misbehave for days.

## Related

- [Automation overview](/features/automation)
- [Message Automations](/features/automation-messages)
- [Automation Engine](/features/automation-engine)
- [User Scripts Gallery](/user-scripts)
- [Community Add-ons](/add-ons/)
- [Meshtastic: LoRa configuration and airtime](https://meshtastic.org/docs/overview/radio-settings/)
