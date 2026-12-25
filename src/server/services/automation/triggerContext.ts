/**
 * Trigger context extraction (#3653, §5.1).
 *
 * Pure helpers that turn a mesh event payload into the `trigger.*` field map the
 * conditions/interpolation read, plus the tight pre-filter matcher used by the
 * engine to fast-fail before heavier evaluation. Node/telemetry hydration of the
 * full DbNode happens in the engine; here we expose what the payload carries.
 */
import type { DbMessage } from '../../../services/database.js';
import type { MeshCoreMessage } from '../../meshcoreManager.js';
import type { ReticulumMessageRow } from '../../../db/repositories/reticulum.js';
import type { MeshCoreNodeEventFacts, NodeAircraftData, NodeUpdateOrigin } from '../dataEventEmitter.js';
import type { TriggerType } from '../../../types/automation.js';
import { clockOffsetText, clockDirection } from '../../../utils/clockOutOfSync.js';
import { compileUserRegex } from '../../../utils/safeRegex.js';
import { formatRoute } from '../../../utils/meshcorePath.js';
import { hopCountEmoji, hopOrMqttEmoji, type HopEmojiOverrides } from '../../../utils/hopEmoji.js';
import { autoAckIsIp, autoAckIsZeroHop } from '../../utils/autoAckDecision.js';
import { REPLY_CONTEXT_TAPBACK, REPLY_CONTEXT_REPLY } from '../../../utils/replyContext.js';

/** Meshtastic broadcast address (0xFFFFFFFF); also defined inline in the manager. */
export const BROADCAST_ADDR = 0xffffffff;

export interface TriggerContext {
  triggerType: TriggerType;
  sourceId: string | null;
  /** Subject node for node/sourceNode variable scope binding (sender / telemetry / updated node). */
  subjectNodeNum: number | null;
  /**
   * Protocol-agnostic subject identity, for cooldown scoping (#4340 Phase 2).
   *
   * `undefined` (the default, and what every Meshtastic builder leaves it as)
   * means "derive it from subjectNodeNum". Set EXPLICITLY only where the
   * subject has an identity that is not a Meshtastic node number — today that
   * is only MeshCore, whose senders are pubkey strings. An explicit `null`
   * means "this event has no stable per-subject identity at all".
   *
   * Not used for node hydration: getNode(sourceId, nodeNum) takes a NUMBER.
   * Variable scoping reads it only through {@link meshCoreSubjectKey} (#5636),
   * which hands MeshCore public keys to buildScopeKey under their own `mc:`
   * prefix; Meshtastic scope keys still come from subjectNodeNum alone.
   */
  subjectNodeKey?: string | null;
  timestamp: number;
  /** `trigger.*` values, keyed WITHOUT the `trigger.` prefix. */
  fields: Record<string, unknown>;
}

/**
 * The subject's cooldown identity, or null when the event has none.
 * Explicit `subjectNodeKey` wins; otherwise derive from `subjectNodeNum`.
 */
export function subjectKeyOf(ctx: TriggerContext): string | null {
  if (ctx.subjectNodeKey !== undefined) return ctx.subjectNodeKey;
  return ctx.subjectNodeNum == null ? null : String(ctx.subjectNodeNum);
}

/**
 * The MeshCore public key that node-scoped VARIABLES key off (#5636), or null.
 *
 * MeshCore has no node number, so a node / sourceNode variable had nothing to
 * key on and never saved on a MeshCore trigger. A MeshCore context already
 * carries the subject's public key in `subjectNodeKey` (DM / room-post sender,
 * discovered / updated / silent / recovered node). Null for:
 *  - any event with a node number (Meshtastic keeps its numeric key);
 *  - a MeshCore CHANNEL post, whose only "sender" is the `channel-<idx>` slot
 *    every poster shares (subjectNodeKey is null there);
 *  - Reticulum, which is not MeshCore and whose scoping this does not change.
 */
export function meshCoreSubjectKey(ctx: TriggerContext): string | null {
  if (ctx.subjectNodeNum != null) return null;
  if (typeof ctx.subjectNodeKey !== 'string' || ctx.subjectNodeKey.length === 0) return null;
  if (ctx.fields?.protocol === 'reticulum') return null;
  return ctx.subjectNodeKey;
}

/** Derived hop count: hopStart − hopLimit when both present (0 ⇒ direct/zero-hop). */
export function deriveHops(msg: Pick<DbMessage, 'hopStart' | 'hopLimit'>): number | undefined {
  if (typeof msg.hopStart === 'number' && typeof msg.hopLimit === 'number') {
    return msg.hopStart - msg.hopLimit;
  }
  return undefined;
}

/**
 * Optional pre-resolved labels the caller (engine service) looks up from the DB
 * and threads into the builder, so the pure builder stays DB-free. Populate the
 * universal `fromName` / `channelName` / `senderLabel` tokens (#3978).
 */
export interface MessageContextLabels {
  /** Sender's display name (long name → short name). The builder falls back to `fromId`. */
  fromName?: string | null;
  /** The message's channel slot name for its source. Ignored for DMs. */
  channelName?: string | null;
  /**
   * True when the message was ingested through an MQTT source (`mqtt_broker` /
   * `mqtt_bridge`) rather than over our own RF link (#4594). Resolved by the
   * engine from `NodeDataProvider.getSourceType`, since the pure builder has no
   * DB access. Absent/false → today's hop-count behaviour.
   */
  viaMqttSource?: boolean;
  /** The source's chosen 0-hop / MQTT glyphs (#5890). Absent → built-in. */
  hopEmojis?: HopEmojiOverrides;
}

/** Build the trigger context for a `message:new` event. */
export function buildMessageContext(
  msg: DbMessage,
  sourceId: string | null,
  timestamp: number,
  labels?: MessageContextLabels,
): TriggerContext {
  const to = Number(msg.toNodeNum);
  // Message ids are `${sourceId}_${fromNum}_${packetId}` (load-bearing format);
  // the trailing segment is the Meshtastic packet id used as a tapback replyId.
  const parsedPacketId = Number(String(msg.id).split('_').pop());
  const isDM = to !== BROADCAST_ADDR;
  const isBroadcast = to === BROADCAST_ADDR;
  const fromId = msg.fromNodeId != null ? String(msg.fromNodeId) : undefined;
  // Universal, cross-protocol tokens (#3978). `fromName` is the sender's display
  // name degrading long → short → id; `channelName` is the channel's name (no
  // meaningful channel label on a DM); `senderLabel` is the "just works" label
  // for addressing a reply, preferring the name, then the channel, then the id.
  const fromName = (labels?.fromName && String(labels.fromName).trim()) || fromId;
  const channelName = isDM ? undefined : (labels?.channelName ?? undefined);
  const senderLabel = fromName || channelName || fromId;
  const hops = deriveHops(msg);
  // #4697: a tapback (msg.emoji set — text IS the emoji glyph) or a threaded
  // reply (msg.replyId set, no emoji) reads as an ordinary standalone message
  // once relayed to a protocol with no reply/thread concept of its own (the
  // MT→MC bridge template, `bridge.ts`). MeshCore's send API has no reply-id
  // field to preserve real threading (`meshActionDeps.ts`), so this is the
  // best available signal: a short text prefix marking the message as a
  // reaction/reply rather than fresh chat. Empty string (not undefined) so it
  // always renders, matching the other always-present derived fields below.
  const isTapback = msg.emoji != null && Number(msg.emoji) > 0;
  const isReply = !isTapback && msg.replyId != null;
  const replyContext = isTapback ? REPLY_CONTEXT_TAPBACK : isReply ? REPLY_CONTEXT_REPLY : '';
  const fields: Record<string, unknown> = {
    isTapback,
    from: Number(msg.fromNodeNum),
    fromId: msg.fromNodeId,
    fromName,
    to,
    toId: msg.toNodeId,
    text: msg.text,
    channel: msg.channel,
    channelName,
    senderLabel,
    portnum: msg.portnum,
    packetId: Number.isFinite(parsedPacketId) ? parsedPacketId : undefined,
    hops,
    // #4340: hopCountEmoji clamps a negative hop count to 0 (*️⃣), but `hops`
    // above is deriveHops' raw (possibly negative, on a malformed hopStart <
    // hopLimit packet) value — deliberately NOT aligned. Changing deriveHops to
    // guard against this would silently alter every existing condition.numeric
    // on field `hops`, so the divergence is documented here instead.
    // #4594: an MQTT source overrides the hop glyph entirely with #️⃣ — the
    // message never crossed our RF link, so its hop count describes the bridging
    // node's path, not ours. Keyed on the SOURCE TYPE, never on `msg.viaMqtt`:
    // the per-packet flag is routinely true on an ordinary meshtastic_tcp source
    // (an MQTT gateway node rebroadcast the packet onto RF, and we did receive it
    // over RF), so keying on it would silently change the glyph existing
    // automations already emit. Keyed this way, the new glyph is unreachable for
    // every source type that can fire an automation today.
    hopEmoji: hopOrMqttEmoji(hops, labels?.viaMqttSource, labels?.hopEmojis),
    /**
     * True when the message arrived through an MQTT source. Exposed as its own
     * token so a rule can branch on transport without string-matching hopEmoji.
     */
    viaMqttSource: labels?.viaMqttSource === true,
    hopStart: msg.hopStart,
    hopLimit: msg.hopLimit,
    // #4340 Phase 4. AutoAck floors a missing/malformed hop count to 0 and treats it
    // as ZeroHop (meshtasticManager.ts:10170-10178). `hops` above deliberately keeps
    // deriveHops' raw value (undefined / possibly negative) — see the Phase 1 note.
    // `zeroHop` is the AutoAck-faithful, TOTAL 1/0 form: it is never NaN, so a rule
    // can branch on it inside a flat AND-chain instead of needing condition ports.
    // #5796: an IP message (MQTT or multicast UDP, by flag or transport) is
    // never zero-hop, exactly as in checkAutoAcknowledge.
    zeroHop: autoAckIsZeroHop(typeof hops === 'number' && hops > 0 ? hops : 0, msg.viaMqtt, msg.transportMechanism) ? 1 : 0,
    // #5796: the matrix's IP row as a TOTAL 1/0 field (never NaN). 1 when the
    // packet reached the node over MQTT or multicast UDP — the same
    // autoAckIsIp() that picks the IP row in checkAutoAcknowledge. Distinct
    // from viaMqttSource (the SOURCE type) and wider than viaMqtt (adds UDP).
    viaIp: autoAckIsIp(msg.viaMqtt, msg.transportMechanism) ? 1 : 0,
    isDM,
    isChannel: isBroadcast,
    isBroadcast,
    wantAck: msg.wantAck,
    replyId: msg.replyId,
    emoji: msg.emoji,
    replyContext,
    snr: msg.rxSnr,
    rssi: msg.rxRssi,
    viaMqtt: msg.viaMqtt,
    decryptedBy: msg.decryptedBy,
    // #6449: the sender set Data.bitfield bit 2 (sent by a bot/script). False
    // when the bit is clear or the bitfield was absent.
    isAutomation: msg.isAutomation === true,
    protocol: 'meshtastic',
    protocolShort: 'MT',
    sourceId,
    timestamp,
  };
  return {
    triggerType: 'trigger.message',
    sourceId,
    subjectNodeNum: Number(msg.fromNodeNum),
    timestamp,
    fields,
  };
}

/**
 * A received MeshCore channel message carries no sender pubkey on the wire, so
 * the manager stores the channel slot in `fromPublicKey` as `channel-<idx>`
 * (see `MeshCoreManager.channelPublicKey`). Parse that back to the slot index;
 * returns undefined for DMs/room posts (a real/author pubkey, not a channel).
 */
export function parseMeshCoreChannelIdx(fromPublicKey: string | undefined): number | undefined {
  const m = /^channel-(\d+)$/.exec(fromPublicKey ?? '');
  return m ? Number(m[1]) : undefined;
}

/**
 * Channel slot of a MeshCore message row, whichever direction it travelled.
 * A RECEIVED channel post keeps `channel-<idx>` in `fromPublicKey` (above), but
 * an OUTGOING one (the operator's own send, stored by `sendMessage` /
 * `sendChannelMessageAs`) keeps our own pubkey in `fromPublicKey` and the
 * `channel-<idx>` slot in `toPublicKey`. Reading only `fromPublicKey` made our
 * own channel posts look like DMs, so the MT↔MC bridge (which opts into
 * self-origin events via `includeSelf`) never relayed them (#6409).
 */
export function meshCoreMessageChannelIdx(
  msg: { fromPublicKey?: string | null; toPublicKey?: string | null },
): number | undefined {
  return parseMeshCoreChannelIdx(msg.fromPublicKey ?? undefined)
    ?? parseMeshCoreChannelIdx(msg.toPublicKey ?? undefined);
}

/**
 * Build the trigger context for a MeshCore `meshcore:message` event (#3833).
 *
 * MeshCore identity is a public-key string — there is no Meshtastic `nodeNum`,
 * `portnum`, or numeric packet id — so this is a parallel builder to
 * {@link buildMessageContext} rather than a coercion into `DbMessage` (which
 * would corrupt the `Number()`-based matcher). `triggerType` stays
 * `'trigger.message'` so the SAME message automations fire on both protocols.
 */
export function buildMeshCoreMessageContext(
  msg: MeshCoreMessage,
  sourceId: string | null,
  timestamp: number,
  labels?: {
    channelName?: string | null;
    reactionTarget?: { text: string; fromName: string | null } | null;
    hopEmojis?: HopEmojiOverrides;
    /** The route with relay names, resolved by the engine only when a rule can use it (#6937). */
    routeNames?: string;
  },
): TriggerContext {
  const isTapback = !!msg.reactionEmoji;
  const channelIdx = meshCoreMessageChannelIdx(msg);
  const isChannel = channelIdx !== undefined;
  const isRoom = msg.messageType === 'room_post';
  // DM = addressed to us (recipient pubkey set) and not a channel/room post.
  const isDM = !isChannel && !isRoom && msg.toPublicKey != null;
  const scopeCode = msg.scopeCode ?? undefined;
  const fromName = msg.fromName ?? undefined;
  const fromId = msg.fromPublicKey != null ? String(msg.fromPublicKey) : undefined;
  // channelName is only meaningful for a channel post; DMs/room posts have none.
  const channelName = isChannel ? (labels?.channelName ?? undefined) : undefined;
  // Universal "just works" reply label (#3978): the sender's name if we have one
  // (channel posts may carry no name prefix), else the channel name, else the raw
  // id (a pubkey for DMs/rooms, or the synthetic `channel-<idx>` key).
  const senderLabel = fromName || channelName || fromId;
  const hops = msg.hopCount ?? undefined;
  const fields: Record<string, unknown> = {
    // MeshCore senders are pubkey strings; channel messages have no per-sender
    // pubkey, so `from` is the synthetic `channel-<idx>` key. `fromName` carries
    // the display name a channel sender prefixed onto the body, when present.
    from: msg.fromPublicKey,
    fromId: msg.fromPublicKey,
    fromName,
    channelName,
    senderLabel,
    to: msg.toPublicKey,
    toId: msg.toPublicKey,
    text: msg.text,
    // Row id of the received message (#5762): a MeshCore tapback reacts to it.
    // On a reaction trigger (#5763) this is the reaction row's own id.
    meshcoreMessageId: msg.id,
    isTapback,
    emoji: isTapback ? 1 : undefined,
    replyContext: isTapback ? REPLY_CONTEXT_TAPBACK : '',
    reactionTargetId: isTapback ? (msg.reactionTargetId ?? undefined) : undefined,
    reactionTargetText: isTapback ? (labels?.reactionTarget?.text ?? undefined) : undefined,
    reactionTargetSender: isTapback
      ? (labels?.reactionTarget?.fromName ?? msg.reactionTargetSender ?? undefined)
      : undefined,
    channel: channelIdx,
    isDM,
    isChannel,
    isBroadcast: isChannel,
    hops,
    // #6937: the relays this copy came through, as {ROUTE} / {ROUTE_NAMES} show
    // them. Observed route only: undefined when the frame carried none.
    route: formatRoute(msg.routePath, msg.hopCount),
    routeNames: labels?.routeNames,
    // #4340: same shared table as the Meshtastic context; the token is usable
    // in action.sendMessage bodies.
    // #4594: MeshCore sources are never `mqtt_broker`/`mqtt_bridge`, so the MQTT
    // glyph is unreachable here — `hopCountEmoji` directly, and the companion
    // token is a constant false so it is never undefined on a message trigger.
    hopEmoji: hopCountEmoji(hops, labels?.hopEmojis),
    viaMqttSource: false,
    // #4340 Phase 4: same derivation as buildMessageContext. MeshCore messages
    // carry no viaMqtt concept — `undefined` reads as not-MQTT, never NaN.
    zeroHop: autoAckIsZeroHop(typeof hops === 'number' && hops > 0 ? hops : 0, undefined) ? 1 : 0,
    viaIp: 0,
    snr: msg.snr,
    rssi: msg.rssi,
    // MeshCore scope/region (#3833). `scopeCode` 0 = explicitly unscoped, null/
    // absent = no scope info; `scopeName` = resolved region name (null when
    // unscoped or scoped-but-unknown). Powers the "respond on trigger scope" mode.
    scopeCode,
    scopeName: msg.scopeName ?? undefined,
    scoped: scopeCode != null && scopeCode !== 0,
    // #5357: MeshCore packet hash (16 UPPERCASE hex) of the frame this message
    // arrived in — the key map.meshcore.com.hr/#/packets/<hash> and other
    // analyzers use. Undefined when the raw frame couldn't be matched (room
    // posts, backlog synced after reconnect, unverified channel frames); for
    // companion DMs it is best-effort (sender src_hash + path_len correlation).
    packetHash: msg.packetHash || undefined,
    protocol: 'meshcore',
    protocolShort: 'MC',
    sourceId,
    timestamp,
  };
  return {
    triggerType: 'trigger.message',
    sourceId,
    // No Meshtastic-style numeric node → no node.* hydration for MeshCore messages.
    subjectNodeNum: null,
    // #4340 Phase 2: MeshCore has no node numbers, so per-node cooldown keys off
    // the sender pubkey instead — the same identity meshcoreManager's own auto-ack
    // cooldown uses (meshcoreManager.ts:6909). A DM/room post carries the real
    // sender key. A CHANNEL post does not: `fromPublicKey` is the synthetic
    // `channel-<idx>` slot key SHARED by every sender on that channel (see
    // parseMeshCoreChannelIdx above), so keying by it would look per-node while
    // actually being per-channel. Null there, which degrades to the automation-wide
    // key rather than lying.
    subjectNodeKey: isChannel ? null : (msg.fromPublicKey ?? null),
    timestamp,
    fields,
  };
}

/**
 * Build the trigger context for a Reticulum `reticulum:message` event
 * (#3960 Phase 2 WP3). `triggerType` stays `'trigger.message'` so the SAME
 * message automations fire across Meshtastic/MeshCore/Reticulum — same
 * cross-protocol convention as {@link buildMeshCoreMessageContext}.
 *
 * The event only ever reaches the automation engine for genuinely INBOUND
 * messages — `ReticulumManager`'s self-origin guard (mirrors `utils/ownNodes.ts`
 * #3914) skips emitting `reticulum:message` entirely for a row whose
 * `fromHash` is one of MeshMonitor's own LXMF destinations, so there is no
 * separate self-check to perform here (unlike the Meshtastic/MeshCore
 * builders, whose engine call sites re-check self-origin at consumption
 * time — Reticulum's guard already ran upstream, before this event was ever
 * raised).
 *
 * LXMF has no channel concept (every message is a direct address-to-address
 * DM), so `channel`/`channelName` are always unset here — a rule filtering
 * on either never matches a Reticulum message (see
 * {@link reticulumMessageMatchesFilter}).
 *
 * `opts.displayName` is the sender's announced display name (from the
 * `reticulum_destinations` row), resolved by the engine call site; it fills
 * `fromName`/`senderLabel` so a reply can address the sender by name. Both
 * fall back to the raw LXMF hash when no name has been announced.
 *
 * `messageHash` is this message's own LXMF hash (the part of `msg.id` after the
 * `${sourceId}_` prefix), so "Reply to the triggering message" can set it as
 * the outgoing `replyToHash`. (`replyToHash`/`threadHash` on the context are the
 * INBOUND message's own reply/thread markers, not a handle to reply TO it.)
 */
export function buildReticulumMessageContext(
  msg: ReticulumMessageRow,
  sourceId: string | null,
  timestamp: number,
  opts: { displayName?: string | null } = {},
): TriggerContext {
  const fromId = msg.fromHash;
  const displayName = opts.displayName?.trim() || undefined;
  const senderLabel = displayName ?? fromId;
  // The LXMF hash of THIS message (id = `${sourceId}_${hash}`), for replyToHash.
  const id = typeof msg.id === 'string' ? msg.id : '';
  const prefix = `${msg.sourceId ?? ''}_`;
  const messageHash = id.startsWith(prefix) ? id.slice(prefix.length) : id;
  const fields: Record<string, unknown> = {
    from: msg.fromHash,
    fromId: msg.fromHash,
    fromName: displayName,
    to: msg.toHash,
    toId: msg.toHash,
    text: msg.content,
    title: msg.title,
    messageHash,
    channel: undefined,
    channelName: undefined,
    senderLabel,
    isDM: true,
    isChannel: false,
    isBroadcast: false,
    hops: undefined,
    hopEmoji: hopCountEmoji(undefined),
    viaMqttSource: false,
    zeroHop: 0,
    viaIp: 0,
    snr: msg.snr,
    rssi: msg.rssi,
    quality: msg.quality,
    method: msg.method,
    signatureValidated: msg.signatureValidated,
    ratcheted: msg.ratcheted,
    replyToHash: msg.replyToHash,
    threadHash: msg.threadHash,
    protocol: 'reticulum',
    protocolShort: 'RET',
    sourceId,
    timestamp,
  };
  return {
    triggerType: 'trigger.message',
    sourceId,
    subjectNodeNum: null,
    subjectNodeKey: msg.fromHash,
    timestamp,
    fields,
  };
}

/** Build the trigger context for a node discovered/updated event. */
export function buildNodeContext(
  triggerType: 'trigger.nodeDiscovered' | 'trigger.nodeUpdated',
  nodeNum: number,
  changedKeys: string[],
  sourceId: string | null,
  timestamp: number,
  origin?: NodeUpdateOrigin,
): TriggerContext {
  // #5534: identity of the packet that produced this node event. Read ONLY from
  // this event's own payload — never cached across events — so an update with
  // no originating packet (device NodeDB sync, manual edit, merge) renders both
  // tokens as '' rather than a previous packet's values. Meshtastic supplies
  // `packetId` (unsigned 32-bit MeshPacket id; 0 means "no id"); MeshCore
  // supplies `packetHash` (16 UPPERCASE hex, same as trigger.message, #5357).
  const rawId = Number(origin?.packetId);
  const packetId = Number.isFinite(rawId) && rawId !== 0 ? rawId >>> 0 : undefined;
  const packetHash = origin?.packetHash ? String(origin.packetHash) : undefined;
  return {
    triggerType,
    sourceId,
    subjectNodeNum: Number(nodeNum),
    timestamp,
    fields: {
      nodeNum: Number(nodeNum),
      changed: changedKeys,
      packetId,
      packetHash,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context for a MeshCore node discovered/updated event (#5534).
 *
 * MeshCore nodes have no numeric node id, so — like {@link buildNodeStaleContext}
 * — `subjectNodeNum` is null (no `{{ node.* }}` hydration) and `subjectNodeKey`
 * is the public key, which keys per-node cooldown. `name` carries the contact's
 * display name since `node.*` cannot. `packetHash` is the advert's hash when the
 * event came from a received advert, else undefined (renders '').
 *
 * #5595 — `facts` adds the contact fields a template wants, under `trigger.*`:
 *  - `roleName`: Companion / Repeater / Room Server / Sensor; '' when unknown.
 *  - `hops`: relays the advert frame that fired this event crossed. Undefined
 *    (renders '') when no advert frame fired it. Never the cached route.
 *  - `routeHops`: hop count of the cached forwarding route; undefined = flood.
 *  - `lastHeard`: epoch ms, the same unit as `trigger.nodeStale`.
 *  - `ageMinutes` (#5675): whole minutes from `lastHeard` to this event, by
 *    the same formula as `{{ node.ageMinutes }}` on Meshtastic. Undefined
 *    (renders '') when `lastHeard` is unknown.
 * MeshCore has no short name, so there is no `shortName` field: a template
 * that uses `{{ trigger.shortName }}` renders ''.
 */
export function buildMeshCoreNodeContext(
  triggerType: 'trigger.nodeDiscovered' | 'trigger.nodeUpdated',
  publicKey: string,
  changedKeys: string[],
  sourceId: string | null,
  timestamp: number,
  origin?: NodeUpdateOrigin,
  name?: string | null,
  facts?: MeshCoreNodeEventFacts,
): TriggerContext {
  const lastHeard = epochMsOrUndefined(facts?.lastHeard);
  return {
    triggerType,
    sourceId,
    subjectNodeNum: null,
    subjectNodeKey: publicKey,
    timestamp,
    fields: {
      nodeNum: null,
      publicKey,
      name: name || undefined,
      changed: changedKeys,
      packetId: undefined,
      packetHash: origin?.packetHash ? String(origin.packetHash) : undefined,
      roleName: meshCoreRoleName(facts?.advType),
      hops: hopCountOrUndefined(facts?.hops),
      routeHops: hopCountOrUndefined(facts?.routeHops),
      lastHeard,
      ageMinutes: lastHeard === undefined ? undefined : ageMinutesSince(lastHeard, timestamp),
      protocol: 'meshcore',
      protocolShort: 'MC',
      sourceId,
      timestamp,
    },
  };
}

/**
 * MeshCore advert type → role label for `{{ trigger.roleName }}` (#5595).
 * Firmware ADV_TYPE: 1 Chat (Companion), 2 Repeater, 3 Room, 4 Sensor. The
 * labels match the node list (components/MeshCore/meshcoreRole.ts). Unknown,
 * unset or out-of-range → '' so a template renders blank rather than "Unknown".
 */
const MESHCORE_ROLE_NAMES: Record<number, string> = {
  1: 'Companion',
  2: 'Repeater',
  3: 'Room Server',
  4: 'Sensor',
};
export function meshCoreRoleName(advType: unknown): string {
  // Number(null) is 0, which is "unknown" here too.
  return MESHCORE_ROLE_NAMES[Number(advType)] ?? '';
}

/** A whole, non-negative hop count; anything else is "not known". 0 is real. */
function hopCountOrUndefined(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : undefined;
}

/**
 * Epoch MILLISECONDS, or undefined. MeshCore keeps some times in seconds
 * (`last_advert`, `last_mod`); a value too small to be a millisecond stamp
 * (before 1973) is taken as seconds and scaled, so a caller that hands over
 * the wrong unit cannot put a 1970 date in a notification.
 */
function epochMsOrUndefined(v: unknown): number | undefined {
  if (v === null || v === undefined || v === '') return undefined;
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.round(n < 1e11 ? n * 1000 : n);
}

/**
 * Whole minutes from `lastHeardMs` to `nowMs`, both epoch MILLISECONDS: rounded
 * to the nearest minute and never negative, so a stamp a little ahead of our
 * clock reads 0. The one formula behind `{{ node.ageMinutes }}` (Meshtastic)
 * and `{{ trigger.ageMinutes }}` on the MeshCore node triggers (#5675). The
 * caller settles the unit first; this does not guess it.
 */
export function ageMinutesSince(lastHeardMs: number, nowMs: number): number {
  return Math.max(0, Math.round((nowMs - lastHeardMs) / 60000));
}

/**
 * Build the trigger context when a watched node crosses its staleness threshold
 * (`trigger.nodeStale` — "heartbeat lost", #4558 Phase A). Subject node = the
 * node that went quiet, so `{{ node.* }}` hydration and node-scoped cooldown work
 * for Meshtastic. MeshCore nodes carry no numeric node id, so `subjectNodeNum`
 * is null and `subjectNodeKey` is set explicitly to the public key (the same
 * degrade a MeshCore DM uses) — that keys per-node cooldown off the pubkey.
 */
export function buildNodeStaleContext(
  nodeNum: number | null,
  publicKey: string | null,
  ageMinutes: number,
  staleAfterMinutes: number,
  lastHeardMs: number | null,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.nodeStale',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    // undefined ⇒ derive from subjectNodeNum (Meshtastic); explicit pubkey for MeshCore.
    subjectNodeKey: nodeNum == null ? (publicKey ?? null) : undefined,
    timestamp,
    fields: {
      nodeNum: nodeNum == null ? null : Number(nodeNum),
      publicKey: publicKey ?? undefined,
      ageMinutes,
      staleAfterMinutes,
      lastHeard: lastHeardMs ?? undefined,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context when a previously-stale node is heard again
 * (`trigger.nodeOnline` — "recovery", #4558 Phase A). Mirrors
 * {@link buildNodeStaleContext}; `offlineDurationMinutes` is the gap between the
 * last time we heard the node before it went silent and now hearing it again.
 */
export function buildNodeOnlineContext(
  nodeNum: number | null,
  publicKey: string | null,
  offlineDurationMinutes: number,
  staleAfterMinutes: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.nodeOnline',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    subjectNodeKey: nodeNum == null ? (publicKey ?? null) : undefined,
    timestamp,
    fields: {
      nodeNum: nodeNum == null ? null : Number(nodeNum),
      publicKey: publicKey ?? undefined,
      offlineDurationMinutes,
      staleAfterMinutes,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context when a node's uptime counter resets, i.e. an
 * unexpected reboot (`trigger.nodeRebooted` — Device Health #4558 Phase B).
 * Subject node = the node that rebooted, so `{{ node.* }}` hydration and
 * node-scoped cooldown work. Detection (reading the prior uptime from the DB and
 * comparing) happens at the telemetry-save seam; this builder only shapes what
 * the conditions / interpolation read.
 *
 * Meshtastic reboots pass a real `nodeNum` (`publicKey` null). MeshCore reboots
 * (#4558 follow-up) have no Meshtastic node number, so they pass `nodeNum: null`
 * plus the pubkey — `subjectNodeKey` is then set explicitly to the pubkey (the
 * same degrade {@link buildNodeStaleContext} uses), which keys per-node cooldown
 * off the pubkey.
 */
export function buildNodeRebootedContext(
  nodeNum: number | null,
  publicKey: string | null,
  previousUptimeSeconds: number,
  uptimeSeconds: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.nodeRebooted',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    // undefined ⇒ derive from subjectNodeNum (Meshtastic); explicit pubkey for MeshCore.
    subjectNodeKey: nodeNum == null ? (publicKey ?? null) : undefined,
    timestamp,
    fields: {
      nodeNum: nodeNum == null ? null : Number(nodeNum),
      publicKey: publicKey ?? undefined,
      previousUptimeSeconds,
      uptimeSeconds,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context for a confirmed new MeshCore neighbour
 * (`trigger.neighborAdded`, #6274). The subject node is the NEIGHBOUR, so
 * `{{ node.* }}` describes it and node-scoped cooldown keys off its public key;
 * the reporter (the repeater whose table listed it) is in the `reporter*` fields.
 * Detection happened in the neighbour watch; this only shapes what the
 * conditions and interpolation read.
 */
export function buildNeighborAddedContext(
  d: {
    reporterPublicKey: string;
    reporterName?: string | null;
    neighborPublicKey: string;
    firstSeenAt: number;
    lastHeardAt: number;
    snr: number | null;
    sightings: number;
  },
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  const confirmedAfterHours = Math.round(((d.lastHeardAt - d.firstSeenAt) / 3_600_000) * 10) / 10;
  return {
    triggerType: 'trigger.neighborAdded',
    sourceId,
    subjectNodeNum: null,
    subjectNodeKey: d.neighborPublicKey,
    timestamp,
    fields: {
      reporterName: d.reporterName ?? '',
      reporterPublicKey: d.reporterPublicKey,
      neighborPublicKey: d.neighborPublicKey,
      publicKey: d.neighborPublicKey,
      snr: d.snr ?? undefined,
      firstSeenAt: d.firstSeenAt,
      lastHeardAt: d.lastHeardAt,
      confirmedAfterHours,
      sightings: d.sightings,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context for a MeshCore clock sample that starts an
 * out-of-sync episode (`trigger.clockOutOfSync`, #6273). Subject node = the
 * node whose clock is off. Meshtastic passes `nodeNum`; MeshCore has none, so
 * the subject key is the public key (same as {@link buildNodeRebootedContext}).
 * `thresholdSeconds` is the firing automation's own threshold, so this builds
 * one context per automation.
 */
export function buildClockOutOfSyncContext(
  nodeNum: number | null,
  publicKey: string | null,
  offsetSeconds: number,
  sampleSource: 'advert' | 'device' | 'packet',
  thresholdSeconds: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.clockOutOfSync',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    // undefined => derive from subjectNodeNum (Meshtastic); explicit key for MeshCore.
    subjectNodeKey: nodeNum == null ? (publicKey ?? null) : undefined,
    timestamp,
    fields: {
      nodeNum: nodeNum == null ? null : Number(nodeNum),
      publicKey: publicKey ?? undefined,
      offsetSeconds,
      offsetText: clockOffsetText(offsetSeconds),
      direction: clockDirection(offsetSeconds),
      sampleSource,
      thresholdSeconds,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context for a node's transition INTO the likely-aircraft
 * flagged state (`trigger.becameLikelyAircraft` — #5364/#5365 Phase 1 WP3,
 * spec §4.10). Subject node = the flagged node, so `{{ node.* }}` hydration
 * and node-scoped cooldown work. Meshtastic-only (D2), so `nodeNum` is always
 * a real number — no MeshCore pubkey degrade like the reboot/power-changed
 * builders above.
 *
 * Detection (comparing the persisted flag against the new classification, and
 * deciding whether this is a genuine `previous !== true && current === true`
 * transition) already happened at the classification-queue seam
 * (`aircraftClassificationService.ts`); this builder only shapes what the
 * conditions/interpolation read.
 */
export function buildBecameLikelyAircraftContext(
  d: NodeAircraftData,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  const nodeNum = Number(d.nodeNum);
  return {
    triggerType: 'trigger.becameLikelyAircraft',
    sourceId,
    subjectNodeNum: nodeNum,
    timestamp,
    fields: {
      nodeNum,
      altitude: d.altitude,
      heightAboveGround: d.heightAboveGround,
      groundElevation: d.groundElevation,
      basis: d.basis,
      thresholdM: d.thresholdM,
      latitude: d.latitude,
      longitude: d.longitude,
      previousLikelyAircraft: d.previous,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context when a node's power source flips between external/USB
 * power and battery (`trigger.nodePowerChanged` — Device Health #4558 Phase C).
 * Subject node = the node whose power changed, so `{{ node.* }}` hydration and
 * node-scoped cooldown work. Detection (reading the prior batteryLevel from the
 * DB and comparing against the firmware's > 100 "powered" convention) happens at
 * the telemetry-save seam; this builder only shapes what the conditions /
 * interpolation read. `direction` is 'lost' (was powered, now on battery) or
 * 'restored' (was on battery, now powered).
 *
 * Meshtastic passes a real `nodeNum` (`publicKey` null). MeshCore (#4558 parity)
 * has no Meshtastic node number, so it passes `nodeNum: null` plus the pubkey —
 * `subjectNodeKey` is then set explicitly to the pubkey (the same degrade
 * {@link buildNodeRebootedContext} uses), keying per-node cooldown off the
 * pubkey. The MeshCore path derives powered-state from battery voltage and is a
 * HEURISTIC (see detectMeshCorePowerChange).
 */
export function buildNodePowerChangedContext(
  nodeNum: number | null,
  publicKey: string | null,
  previousPowered: boolean,
  powered: boolean,
  batteryLevel: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.nodePowerChanged',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    // undefined ⇒ derive from subjectNodeNum (Meshtastic); explicit pubkey for MeshCore.
    subjectNodeKey: nodeNum == null ? (publicKey ?? null) : undefined,
    timestamp,
    fields: {
      nodeNum: nodeNum == null ? null : Number(nodeNum),
      publicKey: publicKey ?? undefined,
      powered,
      previousPowered,
      direction: powered ? 'restored' : 'lost',
      batteryLevel,
      sourceId,
      timestamp,
    },
  };
}

/**
 * Build the trigger context when a node's battery is steadily DECLINING over a
 * window (`trigger.batteryTrend` — Device Health #4558 Phase E). Subject node =
 * the node whose battery is falling, so `{{ node.* }}` hydration and node-scoped
 * cooldown work. The trend is derived from the durable telemetry history each
 * tick (see runBatteryTrendCheck); this builder only shapes what the conditions /
 * interpolation read.
 *
 * `startLevel`/`latestLevel` are the window's oldest and newest battery readings;
 * `dropPercent` is the decline the automation's `minDropPercent` is compared to.
 *
 * The two protocols carry battery in different units, so the meaning of these
 * fields differs by subject (#4558 follow-up):
 *  - Meshtastic (`nodeNum` set, `publicKey` null): readings are battery-level
 *    (%), and `dropPercent = startLevel - latestLevel` in percentage POINTS.
 *  - MeshCore (`nodeNum` null, `publicKey` set): readings are VOLTS (MeshCore
 *    reports no %), and `dropPercent` is the RELATIVE decline
 *    `(startLevel - latestLevel) / startLevel * 100` so a single `minDropPercent`
 *    threshold stays meaningful across both units. See `runBatteryTrendCheck`.
 *
 * HEURISTIC CAVEAT: neither protocol carries a charge-state field, so a falling
 * battery is only a PROXY for "not charging" (the solar-node alert this exists
 * for). It can false-positive under heavy transient load and is blind to
 * day/night — it deliberately does not model solar hours.
 */
export function buildBatteryTrendContext(
  nodeNum: number | null,
  publicKey: string | null,
  dropPercent: number,
  windowHours: number,
  minDropPercent: number,
  startLevel: number,
  latestLevel: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.batteryTrend',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    // undefined ⇒ derive from subjectNodeNum (Meshtastic); explicit pubkey for MeshCore.
    subjectNodeKey: nodeNum == null ? (publicKey ?? null) : undefined,
    timestamp,
    fields: {
      nodeNum: nodeNum == null ? null : Number(nodeNum),
      publicKey: publicKey ?? undefined,
      dropPercent,
      windowHours,
      minDropPercent,
      startLevel,
      latestLevel,
      sourceId,
      timestamp,
    },
  };
}

/** The MeshCore contact a telemetry reading came from (#6397). */
export interface MeshCoreTelemetrySubject {
  publicKey: string;
  name?: string | null;
  advType?: number | null;
}

/**
 * Build the trigger context for a single telemetry reading (engine fans the batch out).
 *
 * MeshCore readings (#6397) pass `meshcore`: their `nodeNum` is a hash of the
 * public key, so no `{{ node.* }}` row exists for it. They add the same
 * identity tokens the other MeshCore triggers carry: `trigger.publicKey`,
 * `trigger.name` and `trigger.roleName`. `subjectNodeNum` stays the hashed
 * number so the persisted per-node cooldown keeps its key across the upgrade.
 */
export function buildTelemetryContext(
  nodeNum: number,
  telemetryType: string,
  value: number,
  unit: string | undefined,
  sourceId: string | null,
  timestamp: number,
  meshcore?: MeshCoreTelemetrySubject,
): TriggerContext {
  return {
    triggerType: 'trigger.telemetry',
    sourceId,
    subjectNodeNum: Number(nodeNum),
    timestamp,
    fields: {
      nodeNum: Number(nodeNum),
      telemetryType,
      value,
      unit,
      sourceId,
      timestamp,
      ...(meshcore
        ? {
            publicKey: meshcore.publicKey,
            name: meshcore.name || undefined,
            roleName: meshCoreRoleName(meshcore.advType),
          }
        : {}),
    },
  };
}

/**
 * Build the trigger context for a received MeshBeacon (firmware 2.8+, #3854).
 * Subject node = the beaconing node. The offer fields describe a mesh the
 * beacon advertises; they are absent when the beacon carries text only.
 */
export function buildMeshBeaconContext(
  nodeNum: number,
  message: string,
  offer: { channelName?: string; region?: number; preset?: number },
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.meshBeacon',
    sourceId,
    subjectNodeNum: Number(nodeNum),
    timestamp,
    fields: {
      nodeNum: Number(nodeNum),
      message,
      offerChannelName: offer.channelName,
      offerRegion: offer.region,
      offerPreset: offer.preset,
      // Convenience flag so a rule can select "beacons advertising a network"
      // without string-comparing an optional field.
      hasOffer: Boolean(offer.channelName || offer.region || offer.preset !== undefined),
      sourceId,
      timestamp,
    },
  };
}

/** Build the trigger context for a geofence crossing. Subject node = the moving node. */
export function buildGeofenceContext(
  nodeNum: number,
  event: 'enter' | 'exit' | 'dwell',
  latitude: number,
  longitude: number,
  distanceKm: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.geofence',
    sourceId,
    subjectNodeNum: Number(nodeNum),
    timestamp,
    fields: { event, nodeNum: Number(nodeNum), latitude, longitude, distanceKm, sourceId, timestamp },
  };
}

/** Build the trigger context when a watched node flips stationary → mobile. */
export function buildBecameMobileContext(
  nodeNum: number,
  latitude: number | undefined,
  longitude: number | undefined,
  previousMobile: number,
  mobile: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.becameMobile',
    sourceId,
    subjectNodeNum: Number(nodeNum),
    timestamp,
    fields: {
      nodeNum: Number(nodeNum),
      latitude,
      longitude,
      previousMobile,
      mobile,
      sourceId,
      timestamp,
    },
  };
}

/** Build the trigger context when a watched node exceeds its home-distance threshold. */
export function buildLeftHomeContext(
  nodeNum: number,
  latitude: number,
  longitude: number,
  homeLat: number,
  homeLon: number,
  distanceMeters: number,
  thresholdMeters: number,
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  return {
    triggerType: 'trigger.leftHome',
    sourceId,
    subjectNodeNum: Number(nodeNum),
    timestamp,
    fields: {
      nodeNum: Number(nodeNum),
      latitude,
      longitude,
      homeLat,
      homeLon,
      distanceMeters,
      thresholdMeters,
      sourceId,
      timestamp,
    },
  };
}

/** System events the engine can raise (param `event` on a `trigger.system` block). */
export type SystemEvent = 'bootup' | 'source-connected' | 'source-disconnected' | 'upgrade-available';

/**
 * Build the trigger context for a system event. `extra` carries event-specific
 * fields (e.g. upgrade-available → latestVersion / currentVersion / releaseUrl)
 * that conditions and {{ trigger.* }} interpolation can read.
 */
export function buildSystemContext(
  event: SystemEvent,
  sourceId: string | null,
  nodeNum: number | null,
  reason: string | undefined,
  timestamp: number,
  extra?: Record<string, unknown>,
): TriggerContext {
  return {
    triggerType: 'trigger.system',
    sourceId,
    subjectNodeNum: nodeNum == null ? null : Number(nodeNum),
    timestamp,
    fields: { event, sourceId, nodeNum: nodeNum == null ? null : Number(nodeNum), reason, timestamp, ...extra },
  };
}

/** Context for a `trigger.schedule` cron tick — no mesh payload, no subject node. */
export function buildScheduleContext(sourceId: string | null, timestamp: number): TriggerContext {
  return {
    triggerType: 'trigger.schedule',
    sourceId,
    subjectNodeNum: null,
    timestamp,
    fields: { sourceId, timestamp },
  };
}

/**
 * Tight pre-filter for `trigger.message`: cheap checks the engine runs before any
 * graph evaluation. Unset params don't constrain. Returns true on match.
 */
/**
 * Extract the channel names a `trigger.message` filter targets via the multi-select
 * `channels` field (#3974). Entries are `{ name, protocol? }` — the same shape the
 * builder's `channelMulti` renderer emits and `action.sendMessage` resolves. Matching
 * is name-based (protocol is a UI hint only). An empty string is a legitimate,
 * meaningful entry here — it's how the "(Primary)" checkbox represents a source's
 * unnamed slot-0 channel (#4507) — so it is kept, not dropped; only entries that
 * aren't a `{ name: string }` object are excluded.
 */
export function messageFilterChannelNames(params: Record<string, unknown> = {}): string[] {
  if (!Array.isArray(params.channels)) return [];
  return (params.channels as unknown[])
    .map((c) => (c && typeof c === 'object' && typeof (c as Record<string, unknown>).name === 'string'
      ? ((c as Record<string, unknown>).name as string)
      : null))
    .filter((n): n is string => n !== null);
}

/**
 * True when a `trigger.message` params object constrains by channel name — either the
 * legacy scalar `channelName` or the multi-select `channels` array (#3974). The engine
 * uses this to decide whether it must resolve the per-source slot→name before filtering.
 */
export function messageFilterUsesChannelName(params: Record<string, unknown> = {}): boolean {
  if (typeof params.channelName === 'string' && params.channelName.length > 0) return true;
  return messageFilterChannelNames(params).length > 0;
}

/**
 * Sender filter on `trigger.message` (#6449): who sent the message, by the
 * Meshtastic `is_automation` bit (Data.bitfield bit 2). `'any'` (the default for
 * an absent or unknown value, so existing rules are unchanged) does not
 * constrain; `'human'` drops messages that carry the bit; `'automation'` keeps
 * only those. The bit is self-reported, so a message without it — including
 * every MeshCore / Reticulum message, which have no such flag — counts as human.
 */
export type MessageSenderKind = 'any' | 'human' | 'automation';

export function messageFilterSenderKind(params: Record<string, unknown> = {}): MessageSenderKind {
  const v = params.senderKind;
  return v === 'human' || v === 'automation' ? v : 'any';
}

/** True when a message with this `isAutomation` flag passes the sender filter. */
export function senderKindMatches(kind: MessageSenderKind, isAutomation: boolean | null | undefined): boolean {
  if (kind === 'any') return true;
  const automated = isAutomation === true;
  return kind === 'automation' ? automated : !automated;
}

function describeSenderKindMiss(kind: MessageSenderKind, isAutomation: boolean | null | undefined): string | undefined {
  if (senderKindMatches(kind, isAutomation)) return undefined;
  return kind === 'human'
    ? 'sender flagged the message as sent by an automation; the rule only fires on human messages'
    : 'message is not flagged as sent by an automation; the rule only fires on automated messages';
}

/**
 * @param channelName Pre-resolved name of `msg.channel` for its source (the engine
 *   resolves the per-source slot→name once before filtering). Required for the
 *   `params.channelName`/`params.channels` checks to match; when absent, a name
 *   filter fails.
 */
export function messageMatchesFilter(msg: DbMessage, params: Record<string, unknown> = {}, channelName?: string | null): boolean {
  if (params.portnum != null && Number(msg.portnum) !== Number(params.portnum)) return false;
  if (params.from != null && Number(msg.fromNodeNum) !== Number(params.from)) return false;
  if (params.to != null && Number(msg.toNodeNum) !== Number(params.to)) return false;
  if (!senderKindMatches(messageFilterSenderKind(params), msg.isAutomation)) return false;
  // Multi-channel OR-list (#3974) takes precedence over the legacy scalar
  // channel/channelName fields: fire if the resolved name matches ANY entry.
  // A resolved name of '' (Primary's unnamed slot-0) is a legitimate match
  // target (#4507) — only an unresolved (null/undefined) name never matches.
  const channelNames = messageFilterChannelNames(params);
  if (channelNames.length > 0) {
    if (channelName == null) return false;
    const resolved = channelName.toLowerCase();
    if (!channelNames.some((n) => n.toLowerCase() === resolved)) return false;
  } else {
    if (params.channel != null && Number(msg.channel) !== Number(params.channel)) return false;
    // Channel-by-name: portable across sources where the channel sits in a
    // different slot. Case-insensitive; a non-resolving channel never matches.
    if (typeof params.channelName === 'string' && params.channelName.length > 0) {
      if (!channelName || channelName.toLowerCase() !== params.channelName.toLowerCase()) return false;
    }
  }
  const text = msg.text ?? '';
  if (typeof params.textContains === 'string' && params.textContains.length > 0) {
    if (!text.toLowerCase().includes(params.textContains.toLowerCase())) return false;
  }
  if (typeof params.regex === 'string' && params.regex.length > 0) {
    let re: RegExp;
    try {
      // RE2 (linear-time) — immune to ReDoS from user-supplied patterns.
      re = compileUserRegex(params.regex);
    } catch {
      return false; // an invalid/unsupported regex never matches
    }
    if (!re.test(text)) return false;
  }
  return true;
}

/** True only for an explicit boolean `true` (the checkbox); absent/'true' stay off. */
export function messageFilterIncludesMeshCoreReactions(params: Record<string, unknown> = {}): boolean {
  return params.includeMeshCoreReactions === true;
}

/**
 * Pre-filter for MeshCore `trigger.message` events — the MeshCore analogue of
 * {@link messageMatchesFilter}. Honors only cross-protocol params (text/regex/
 * channel/channelName). Meshtastic-only params (`from`/`to`/`portnum`) express
 * node-number intent that can't match a MeshCore pubkey sender, so their
 * presence forces a non-match (a "from node #N" rule never fires on MeshCore).
 *
 * @param channelName Pre-resolved name of the message's channel slot for its
 *   source (same contract as {@link messageMatchesFilter}).
 */
export function meshCoreMessageMatchesFilter(
  msg: MeshCoreMessage,
  params: Record<string, unknown> = {},
  channelName?: string | null,
): boolean {
  if (params.portnum != null || params.from != null || params.to != null) return false;
  if (msg.reactionEmoji && !messageFilterIncludesMeshCoreReactions(params)) return false;
  // MeshCore has no is_automation flag: every message counts as human (#6449).
  if (!senderKindMatches(messageFilterSenderKind(params), undefined)) return false;
  const channelIdx = meshCoreMessageChannelIdx(msg);
  const channelNames = messageFilterChannelNames(params);
  if (channelNames.length > 0) {
    if (channelName == null) return false;
    const resolved = channelName.toLowerCase();
    if (!channelNames.some((n) => n.toLowerCase() === resolved)) return false;
  } else {
    if (params.channel != null && Number(channelIdx) !== Number(params.channel)) return false;
    if (typeof params.channelName === 'string' && params.channelName.length > 0) {
      if (!channelName || channelName.toLowerCase() !== params.channelName.toLowerCase()) return false;
    }
  }
  const text = msg.text ?? '';
  if (typeof params.textContains === 'string' && params.textContains.length > 0) {
    if (!text.toLowerCase().includes(params.textContains.toLowerCase())) return false;
  }
  if (typeof params.regex === 'string' && params.regex.length > 0) {
    let re: RegExp;
    try {
      re = compileUserRegex(params.regex);
    } catch {
      return false;
    }
    if (!re.test(text)) return false;
  }
  return true;
}

/**
 * Live-trace ("view logs") helper — explains WHY a Meshtastic message did not
 * match a rule's trigger filter. Mirrors {@link messageMatchesFilter}'s checks
 * but returns the first failing constraint as a human string (or undefined when
 * it actually matches). Trace-only: invoked solely on a miss while a rule is
 * being traced, so the hot matcher stays untouched.
 */
export function describeMessageFilterMiss(
  msg: DbMessage,
  params: Record<string, unknown> = {},
  channelName?: string | null,
): string | undefined {
  if (params.portnum != null && Number(msg.portnum) !== Number(params.portnum)) return `portnum ${msg.portnum} ≠ ${params.portnum}`;
  if (params.from != null && Number(msg.fromNodeNum) !== Number(params.from)) return `sender #${msg.fromNodeNum} ≠ from #${params.from}`;
  if (params.to != null && Number(msg.toNodeNum) !== Number(params.to)) return `recipient #${msg.toNodeNum} ≠ to #${params.to}`;
  const senderMiss = describeSenderKindMiss(messageFilterSenderKind(params), msg.isAutomation);
  if (senderMiss) return senderMiss;
  const channelNames = messageFilterChannelNames(params);
  if (channelNames.length > 0) {
    const resolved = channelName == null ? null : channelName.toLowerCase();
    if (resolved == null || !channelNames.some((n) => n.toLowerCase() === resolved)) {
      return `channel name "${channelName ?? '(unresolved)'}" not in [${channelNames.join(', ')}]`;
    }
  } else {
    if (params.channel != null && Number(msg.channel) !== Number(params.channel)) return `channel ${msg.channel} ≠ ${params.channel}`;
    if (typeof params.channelName === 'string' && params.channelName.length > 0) {
      if (!channelName || channelName.toLowerCase() !== params.channelName.toLowerCase()) return `channel name "${channelName ?? '(unresolved)'}" ≠ "${params.channelName}"`;
    }
  }
  const text = msg.text ?? '';
  if (typeof params.textContains === 'string' && params.textContains.length > 0) {
    if (!text.toLowerCase().includes(params.textContains.toLowerCase())) return `text does not contain "${params.textContains}"`;
  }
  if (typeof params.regex === 'string' && params.regex.length > 0) {
    try {
      if (!compileUserRegex(params.regex).test(text)) return `text does not match /${params.regex}/`;
    } catch {
      return `invalid regex /${params.regex}/`;
    }
  }
  return undefined; // actually matched (caller shouldn't have asked)
}

/** Live-trace miss explainer for MeshCore messages — mirror of {@link meshCoreMessageMatchesFilter}. */
export function describeMeshCoreFilterMiss(
  msg: MeshCoreMessage,
  params: Record<string, unknown> = {},
  channelName?: string | null,
): string | undefined {
  if (params.portnum != null || params.from != null || params.to != null) {
    return 'rule uses Meshtastic-only filters (from/to/portnum) — never matches MeshCore';
  }
  if (msg.reactionEmoji && !messageFilterIncludesMeshCoreReactions(params)) {
    return 'MeshCore reaction: the rule does not have "Also fire on MeshCore reactions" on';
  }
  const mcSenderMiss = describeSenderKindMiss(messageFilterSenderKind(params), undefined);
  if (mcSenderMiss) return mcSenderMiss;
  const channelIdx = meshCoreMessageChannelIdx(msg);
  const channelNames = messageFilterChannelNames(params);
  if (channelNames.length > 0) {
    const resolved = channelName == null ? null : channelName.toLowerCase();
    if (resolved == null || !channelNames.some((n) => n.toLowerCase() === resolved)) {
      return `channel name "${channelName ?? '(unresolved)'}" not in [${channelNames.join(', ')}]`;
    }
  } else {
    if (params.channel != null && Number(channelIdx) !== Number(params.channel)) return `channel ${channelIdx ?? '(DM)'} ≠ ${params.channel}`;
    if (typeof params.channelName === 'string' && params.channelName.length > 0) {
      if (!channelName || channelName.toLowerCase() !== params.channelName.toLowerCase()) return `channel name "${channelName ?? '(unresolved)'}" ≠ "${params.channelName}"`;
    }
  }
  const text = msg.text ?? '';
  if (typeof params.textContains === 'string' && params.textContains.length > 0) {
    if (!text.toLowerCase().includes(params.textContains.toLowerCase())) return `text does not contain "${params.textContains}"`;
  }
  if (typeof params.regex === 'string' && params.regex.length > 0) {
    try {
      if (!compileUserRegex(params.regex).test(text)) return `text does not match /${params.regex}/`;
    } catch {
      return `invalid regex /${params.regex}/`;
    }
  }
  return undefined;
}

/**
 * Pre-filter for Reticulum `trigger.message` events — the LXMF analogue of
 * {@link messageMatchesFilter}/{@link meshCoreMessageMatchesFilter}. LXMF has
 * no channel concept (every message is a direct address-to-address DM), so
 * ANY channel-oriented param (`channel`/`channelName`/`channels`) forces a
 * non-match, same treatment as Meshtastic-only `from`/`to`/`portnum` params
 * on the MeshCore matcher. Only `textContains`/`regex` (checked against
 * `content`) can match a Reticulum message.
 */
export function reticulumMessageMatchesFilter(msg: ReticulumMessageRow, params: Record<string, unknown> = {}): boolean {
  if (params.portnum != null || params.from != null || params.to != null) return false;
  if (params.channel != null) return false;
  if (typeof params.channelName === 'string' && params.channelName.length > 0) return false;
  if (messageFilterChannelNames(params).length > 0) return false;
  // LXMF has no is_automation flag: every message counts as human (#6449).
  if (!senderKindMatches(messageFilterSenderKind(params), undefined)) return false;

  const text = msg.content ?? '';
  if (typeof params.textContains === 'string' && params.textContains.length > 0) {
    if (!text.toLowerCase().includes(params.textContains.toLowerCase())) return false;
  }
  if (typeof params.regex === 'string' && params.regex.length > 0) {
    let re: RegExp;
    try {
      re = compileUserRegex(params.regex);
    } catch {
      return false;
    }
    if (!re.test(text)) return false;
  }
  return true;
}

/** Live-trace miss explainer for Reticulum messages — mirror of {@link reticulumMessageMatchesFilter}. */
export function describeReticulumFilterMiss(msg: ReticulumMessageRow, params: Record<string, unknown> = {}): string | undefined {
  if (params.portnum != null || params.from != null || params.to != null) {
    return 'rule uses Meshtastic-only filters (from/to/portnum) — never matches Reticulum';
  }
  if (params.channel != null || (typeof params.channelName === 'string' && params.channelName.length > 0) || messageFilterChannelNames(params).length > 0) {
    return 'rule filters by channel — Reticulum/LXMF messages have no channel concept, never matches';
  }
  const rnsSenderMiss = describeSenderKindMiss(messageFilterSenderKind(params), undefined);
  if (rnsSenderMiss) return rnsSenderMiss;
  const text = msg.content ?? '';
  if (typeof params.textContains === 'string' && params.textContains.length > 0) {
    if (!text.toLowerCase().includes(params.textContains.toLowerCase())) return `text does not contain "${params.textContains}"`;
  }
  if (typeof params.regex === 'string' && params.regex.length > 0) {
    try {
      if (!compileUserRegex(params.regex).test(text)) return `text does not match /${params.regex}/`;
    } catch {
      return `invalid regex /${params.regex}/`;
    }
  }
  return undefined;
}

/**
 * Resolve a `{{ trigger.* }}` / system path against a context. Returns undefined
 * for unknown paths (interpolation renders those empty).
 */
export function resolveTriggerPath(ctx: TriggerContext, path: string, now: number): string | number | boolean | null | undefined {
  if (path === 'NOW') return now;
  if (path === 'trigger.sourceId') return ctx.sourceId ?? undefined;
  if (path === 'trigger.timestamp') return ctx.timestamp;
  if (path.startsWith('trigger.')) {
    const key = path.slice('trigger.'.length);
    const v = ctx.fields[key];
    return v == null ? undefined : (v as string | number | boolean);
  }
  return undefined;
}

/**
 * Build the trigger context for a MeshCore path-hash collision that appeared or
 * gained a node (`trigger.pathHashCollision`) or went away
 * (`trigger.pathHashCollisionCleared`), #6803. There is no subject node: the
 * event is about a group of repeaters, so node-scoped cooldown degrades to
 * automation-wide. `sourceId` is set so `condition.sourceFilter` works.
 * Detection happened in the collision watch; this only shapes what the
 * conditions and interpolation read.
 */
export function buildPathHashCollisionContext(
  d: {
    kind: 'detected' | 'cleared';
    width: number;
    sourceWidth: number;
    hash: string;
    nodes: ReadonlyArray<{ publicKey: string; name: string | null }>;
  },
  sourceId: string | null,
  timestamp: number,
): TriggerContext {
  const nodeNames = d.nodes
    .map((n) => (n.name && n.name.trim() ? n.name.trim() : n.publicKey.slice(0, 8)))
    .join(', ');
  return {
    triggerType: d.kind === 'cleared' ? 'trigger.pathHashCollisionCleared' : 'trigger.pathHashCollision',
    sourceId,
    subjectNodeNum: null,
    subjectNodeKey: null,
    timestamp,
    fields: {
      hash: d.hash,
      width: d.width,
      sourceWidth: d.sourceWidth,
      nodeNames,
      nodeKeys: d.nodes.map((n) => n.publicKey).join(', '),
      count: d.nodes.length,
      sourceId,
      timestamp,
    },
  };
}
