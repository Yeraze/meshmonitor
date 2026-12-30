/**
 * The Athens cast (Workspace spec §10): five sources and the Athens node names
 * the boards use. Shapes follow today's API replies, typed by the hooks that
 * read them. Vitest serves it through `fixtureApi` + `renderWorkspace`;
 * Playwright through `tests/workspace-e2e/fixtureRoutes.ts`.
 *
 * Scope: what the Phase 1 shell reads (sources, statuses, config, preferences,
 * settings, auth, unread counts, one Meshtastic poll). Later tasks extend it.
 */
import type { AuthStatus, User } from '../../contexts/AuthContext';
import type { DashboardSource, SourceStatus, UnifiedStatus } from '../../hooks/useDashboardData';
import type { PollConfig, PollData, PollTraceroute, RawMessage } from '../../hooks/usePoll';
import type { TelemetryData } from '../../hooks/useTelemetry';
import type { UnreadBySourceData } from '../../hooks/useUnreadBySource';
import type { UnreadCountsData } from '../../hooks/useUnreadCounts';
import type { Channel, DeviceInfo } from '../../types/device';
import type { MessageEvent } from '../../types/message';
import type { ActivityItem } from '../../types/activity';
import type { EnrichedNeighborInfo } from '../../contexts/MapContext';
import type { MergePreview } from '../../types/nodeIdentityChange';
import type { Waypoint } from '../../types/waypoint';
import type { MqttNativeStatus } from '../../hooks/useMqttNativeSendStatus';
import { PortNum } from '../../server/constants/meshtastic.js';

export const SOURCE_IDS = {
  g2: 'src-g2',
  heltec: 'src-heltec',
  rak: 'src-rak',
  rns: 'src-rns',
  mqtt: 'src-mqtt',
} as const;

const NOW_S = Math.floor(Date.now() / 1000);
const NOW_MS = NOW_S * 1000;
const CREATED = NOW_MS - 90 * 86_400_000;
/** Local midnight today: Activity's Today / Yesterday groups. */
const MIDNIGHT = new Date(NOW_MS).setHours(0, 0, 0, 0);

const sources: DashboardSource[] = [
  { id: SOURCE_IDS.g2, name: 'Station G2', type: 'meshtastic_tcp', enabled: true,
    config: { host: '192.168.1.40', port: 4403 }, createdAt: CREATED, updatedAt: CREATED,
    radio: { frequencyMhz: 869.525, regionName: 'EU_868', modemPreset: 0, txEnabled: true, canTransmit: true } },
  { id: SOURCE_IDS.heltec, name: 'Heltec MeshCore', type: 'meshcore', enabled: true,
    config: { transport: 'tcp', host: '192.168.1.41', port: 5000 }, createdAt: CREATED, updatedAt: CREATED,
    radio: null },
  { id: SOURCE_IDS.rak, name: 'Rooftop RAK', type: 'meshtastic_tcp', enabled: true,
    config: { host: '192.168.1.42', port: 4403 }, createdAt: CREATED, updatedAt: CREATED,
    radio: { frequencyMhz: 869.525, regionName: 'EU_868', modemPreset: 0, txEnabled: true, canTransmit: true } },
  { id: SOURCE_IDS.rns, name: 'Reticulum node', type: 'reticulum', enabled: true,
    config: { host: '192.168.1.43', port: 37428 }, createdAt: CREATED, updatedAt: CREATED, radio: null },
  { id: SOURCE_IDS.mqtt, name: 'Athens MQTT', type: 'mqtt_broker', enabled: true,
    config: { port: 1883 }, createdAt: CREATED, updatedAt: CREATED, radio: null },
];

const statuses: Record<string, SourceStatus> = {
  [SOURCE_IDS.g2]: { sourceId: SOURCE_IDS.g2, sourceName: 'Station G2', sourceType: 'meshtastic_tcp',
    connected: true, nodeNum: 0xa1b2c300, nodeCount: 47, activeNodeCount: 12 },
  [SOURCE_IDS.heltec]: { sourceId: SOURCE_IDS.heltec, sourceName: 'Heltec MeshCore', sourceType: 'meshcore',
    connected: true, nodeCount: 22, activeNodeCount: 9 },
  [SOURCE_IDS.rak]: { sourceId: SOURCE_IDS.rak, sourceName: 'Rooftop RAK', sourceType: 'meshtastic_tcp',
    connected: false, nodeCount: 31, activeNodeCount: 0 },
  [SOURCE_IDS.rns]: { sourceId: SOURCE_IDS.rns, sourceName: 'Reticulum node', sourceType: 'reticulum',
    connected: true, nodeCount: 6, activeNodeCount: 4 },
  [SOURCE_IDS.mqtt]: { sourceId: SOURCE_IDS.mqtt, sourceName: 'Athens MQTT', sourceType: 'mqtt_broker',
    connected: true, nodeCount: 64, activeNodeCount: 28 },
};

const unifiedStatus: UnifiedStatus = { nodeCount: 118, activeNodeCount: 41, connected: true };

const adminUser: User = {
  id: 1, username: 'admin', email: null, displayName: 'Athens Ops', authProvider: 'local',
  isAdmin: true, isActive: true, passwordLocked: false, mfaEnabled: false,
  createdAt: CREATED, lastLoginAt: NOW_MS,
};

const authStatus: AuthStatus = {
  authenticated: true,
  user: adminUser,
  permissions: { global: {}, bySource: {} },
  channelDbPermissions: {},
  oidcEnabled: false,
  localAuthDisabled: false,
  anonymousDisabled: false,
  customTitle: null,
  customLogoUrl: null,
};

/** `GET /api/config`. */
const config: PollConfig = {
  meshtasticNodeIp: '192.168.1.40',
  meshtasticTcpPort: 4403,
  meshtasticUseTls: false,
  meshtasticSourceType: 'meshtastic_tcp',
  baseUrl: '',
  deviceMetadata: { firmwareVersion: '2.7.15.567b8ea', rebootCount: 3 },
  localNodeInfo: { nodeId: '!a1b2c300', longName: 'Station G2', shortName: 'G2' },
};

/** `GET /api/user/preferences` (spec §7.1): the user's saved preference map. */
const userPreferences: Record<string, unknown> = {
  layout: 'workspace',
  // Station G2's Activity was last seen late yesterday: today's three items are unseen (c-home-e4).
  [`workspace.activity.${SOURCE_IDS.g2}`]: MIDNIGHT - 3_600_000,
};

/** `GET /api/settings`: a flat string map. */
const settings: Record<string, string> = {
  maxNodeAgeHours: '24',
  temperatureUnit: 'C',
  distanceUnit: 'km',
  timeFormat: '24',
  dateFormat: 'DD/MM/YYYY',
  theme: 'mocha',
  preferredSortField: 'longName',
  // The composer's Translate chip (useTranslationSettings).
  translationEnabled: 'true',
  // Server › General (r4): the install default layout, the banner offer, the default Meshtastic source.
  defaultLayout: 'classic',
  offerWorkspaceBanner: 'true',
  defaultMeshtasticSourceId: SOURCE_IDS.g2,
  // The device map's Layers drawer offers Ducting only once an admin has turned it on (f2-layers).
  ductingOverlayEnabled: 'true',
};

/** `GET /api/admin/layout-usage` (r4 "Who uses which"). */
const layoutUsage = { windowDays: 30, classic: 9, workspace: 4 };

function node(num: number, longName: string, shortName: string, extra: Partial<DeviceInfo> = {}): DeviceInfo {
  const id = `!${num.toString(16).padStart(8, '0')}`;
  return {
    nodeNum: num,
    user: { id, longName, shortName, hwModel: 43, role: '0' },
    lastHeard: NOW_S - 120,
    snr: 6.5,
    rssi: -92,
    hopsAway: 1,
    ...extra,
  };
}

const nodes: DeviceInfo[] = [
  node(0xa1b2c300, 'Station G2', 'G2', { hopsAway: 0, position: { latitude: 37.9838, longitude: 23.7275, altitude: 110 },
    deviceMetrics: { batteryLevel: 101, voltage: 5.1, channelUtilization: 27, airUtilTx: 3.1 } }),
  // The DM boards' node (10-01, 10-07): a router that reports itself unmessageable, with a key
  // mismatch, a tracked asset, and not in Station G2's device database.
  node(0xa1b2c301, 'Kifisia Rooftop', 'KFR', { user: { id: '!a1b2c301', longName: 'Kifisia Rooftop', shortName: 'KFR',
    hwModel: 43, role: '2', publicKey: 'Kx4pZb0v1cS9mQ2yR7tW3eLh8uN6aJdF0gPi5oVk9w2Q=' }, hopsAway: 2, channel: 0,
    isUnmessagable: true, keyMismatchDetected: true,
    asset: { retentionDays: 365 }, position: { latitude: 38.0742, longitude: 23.8113, altitude: 290 },
    deviceMetrics: { batteryLevel: 88, voltage: 4.02, channelUtilization: 19, airUtilTx: 1.2, uptimeSeconds: 533_000, noiseFloor: -112 },
    nodeStatus: 'Roof relay, solar',
    remoteAdminMetadata: JSON.stringify({ firmwareVersion: '2.7.15.567b8ea', hasWifi: true, hasBluetooth: true, hasEthernet: false, canShutdown: true }),
    // The node page's Admin and Overview (f4, 15-03): firmware, first heard, a low-entropy key, remote admin, a note.
    firmwareVersion: '2.7.15', firstHeard: NOW_S - 70 * 86_400, keyIsLowEntropy: true, isStoreForwardServer: true,
    hasRemoteAdmin: true, lastRemoteAdminCheck: NOW_MS - 7_200_000,
    // The node menus' Aircraft items (15-01, 15-11): not an aircraft by altitude, with a manual mark to clear.
    likelyAircraft: false, aircraftManualMark: 'not_aircraft',
    notes: 'Antenna swapped to the 5 dBi on 3 Nov. Roof access via the building manager.' }),
  // A tracked, moving asset on firmware 2.8 that has stopped sending telemetry (node page Position, 15-02).
  node(0xa1b2c302, 'Athens Rover', 'ROVR', { lastHeard: NOW_S - 600, hopsAway: 2, isMobile: true, asset: { retentionDays: 30 },
    firmwareVersion: '2.8.0', positionTimestamp: NOW_MS - 120_000, telemetryTimestamp: NOW_MS - 2 * 86_400_000,
    position: { latitude: 37.9755, longitude: 23.7348, altitude: 164 }, deviceMetrics: { batteryLevel: 14, voltage: 3.48 } }),
  node(0xa1b2c303, 'Glyfada Beach', 'GLYF', { position: { latitude: 37.8627, longitude: 23.7536 } }),
  node(0xa1b2c304, 'Piraeus Base', 'PIRB', { position: { latitude: 37.9420, longitude: 23.6465 } }),
  node(0xa1b2c305, 'Marousi Mobile', 'MARM', { lastHeard: NOW_S - 5400, hopsAway: 3 }),
  node(0xa1b2c306, 'Hymettus Relay', 'HYMR', { user: { id: '!a1b2c306', longName: 'Hymettus Relay', shortName: 'HYMR',
    hwModel: 9, role: '2' }, position: { latitude: 37.9497, longitude: 23.8037, altitude: 1026 } }),
  node(0xa1b2c307, 'Lycabettus Repeater', 'LYCR', { user: { id: '!a1b2c307', longName: 'Lycabettus Repeater',
    shortName: 'LYCR', hwModel: 9, role: '4' }, position: { latitude: 37.9819, longitude: 23.7432, altitude: 277 } }),
  node(0xa1b2c308, 'Kifisia Weather', 'KFW', { lastHeard: NOW_S - 1800 }),
  // Added from a contact link and not heard yet (Nodes boards: the "Imported" row, 15-15).
  node(0xa1b2c309, 'Penteli Hiker', 'PEN', { lastHeard: undefined, snr: undefined, rssi: undefined, hopsAway: undefined, importedAt: NOW_S - 300 }),
];

function channel(id: number, name: string, role: number): Channel {
  return { id, name, displayName: name, pskSet: true, encryptionStatus: id === 0 ? 'default' : 'secure',
    role, roleName: role === 1 ? 'Primary' : 'Secondary', uplinkEnabled: false, downlinkEnabled: false };
}

const channels: Channel[] = [
  // The admin sees the PSK (channel info's Show); slot 0 shares location.
  { ...channel(0, 'LongFast', 1), psk: 'AQ==', positionPrecision: 13, uplinkEnabled: true },
  channel(1, 'gauntlet', 2),
  channel(2, 'Athens Ops', 2),
];

function message(
  n: number, fromNum: number, toNodeId: string, channelId: number, text: string, agoS: number, extra: Partial<RawMessage> = {},
): RawMessage {
  const fromNodeId = `!${fromNum.toString(16).padStart(8, '0')}`;
  const ts = (NOW_S - agoS) * 1000;
  return { id: `${SOURCE_IDS.g2}_${fromNum}_${n}`, from: fromNodeId, to: toNodeId, fromNodeId, toNodeId, text,
    channel: channelId, portnum: PortNum.TEXT_MESSAGE_APP, timestamp: ts, receivedAt: ts, hopStart: 3, hopLimit: 2, rxSnr: 6.5, rxRssi: -92, ...extra };
}

const BROADCAST = '!ffffffff';
const KIFISIA = '!a1b2c301';
const messages: RawMessage[] = [
  message(1, 0xa1b2c301, BROADCAST, 0, 'Morning from Kifisia, Lycabettus loud and clear', 3600),
  message(2, 0xa1b2c307, BROADCAST, 0, 'Lycabettus back on solar', 1800),
  message(3, 0xa1b2c303, BROADCAST, 0, 'Glyfada Beach checking in', 900),
  message(4, 0xa1b2c300, BROADCAST, 1, 'gauntlet test 1', 300),
  message(5, 0xa1b2c302, '!a1b2c300', -1, 'Heading up Hymettus, will relay this morning', 240),
  // Ours, acknowledged by the mesh (the thread's "Delivered").
  message(6, 0xa1b2c300, BROADCAST, 0, 'Welcome back! Hearing you direct from Kifisia', 600, { deliveryState: 'delivered', isLocalMessage: true }),
  // The Kifisia Rooftop DM (10-01): theirs, then ours in each ack state.
  message(7, 0xa1b2c301, KIFISIA, -1, 'Can you run a traceroute to me?', 1500),
  ...([
    [8, 'Running one now, should be 2 hops via Hymettus', 1440, 'confirmed'],
    [9, 'Battery looks fine', 1380, 'delivered'],
    [10, 'Back on LongFast later?', 1320, undefined],
    [11, 'Ping me if the relay drops', 1260, 'failed'],
    [12, 'Thanks!', 5, undefined],
  ] as const).map(([n, text, ago, deliveryState]) =>
    message(n, 0xa1b2c300, KIFISIA, -1, text, ago, { deliveryState, isLocalMessage: true, wantAck: true })),
  // Kifisia's 👍 on "Running one now" (10-02's reaction chip).
  message(13, 0xa1b2c301, '!a1b2c300', -1, '👍', 1410, { replyId: 8, emoji: 1 }),
];

/**
 * The stored send timeline of "Running one now" (10-02 / 10-10): no ACK on the first
 * attempt, the queue's retry (attempt 2), then the destination's ACK.
 */
const RUNNING_ID = `${SOURCE_IDS.g2}_${0xa1b2c300}_8`;
const sentAt = (NOW_S - 1440) * 1000;
const messageEvents: MessageEvent[] = ([
  ['submitted', 'observed', 0, null],
  ['sent_to_radio', 'observed', 1_000, null],
  ['timeout', 'inferred', 30_000, null],
  ['retry', 'observed', 66_000, JSON.stringify({ attempt: 2 })],
  ['confirmed', 'reported', 72_000, null],
] as const).map(([eventType, provenance, after, detail], i) => ({
  id: i + 1, sourceId: SOURCE_IDS.g2, messageId: RUNNING_ID, eventType, provenance, detail,
  timestamp: sentAt + after, createdAt: sentAt + after,
}));

/** POST /api/translate: 10-09's preview, over one LoRa packet. */
const translation = {
  translatedText:
    'Τρέχω ένα τώρα, θα πρέπει να είναι 2 βήματα μέσω Χαλανδρίου, μετά θα δοκιμάσω τον αναμεταδότη του Υμηττού το μεσημέρι',
  targetLanguage: 'el',
  provider: 'fixture',
};

/** Kifisia Rooftop's last four hours (the node page's Telemetry tab, f5). */
const telemetry: TelemetryData[] = ([
  ['batteryLevel', 88, 1, '%'],
  ['voltage', 4.02, 0.01, 'V'],
  ['channelUtilization', 12, 2, '%'],
  ['temperature', 14, 1, '°C'],
] as const).flatMap(([telemetryType, base, step, unit]) => [0, 1, 2, 3].map((i) => ({
  nodeId: '!a1b2c301', nodeNum: 0xa1b2c301, telemetryType,
  timestamp: NOW_MS - i * 3_600_000, value: base + i * step, unit, createdAt: NOW_MS - i * 3_600_000,
})));

/**
 * `GET /api/assets/:nodeNum/track` for Athens Rover (15-02): one gap segment of 16 fixes up the
 * Piraeus–Marousi line over the last four hours, oldest first.
 */
const roverTrack = {
  nodeNum: 0xa1b2c302, retentionDays: 30, hours: 720, windowStartMs: NOW_MS - 30 * 86_400_000, totalFixes: 16,
  segments: [Array.from({ length: 16 }, (_, i) => ({
    latitude: 37.93 + i * 0.006, longitude: 23.66 + i * 0.006, timestamp: NOW_MS - (16 - i) * 15 * 60_000,
  }))],
};

/**
 * Station G2 ↔ Kifisia Rooftop via Hymettus Relay (the DM's traceroute strip), newest first. The
 * poll carries them without ids; the stored list (participation) has the older two, so the
 * strip shows the poll's newest as "Latest", with Statistical from the pair history.
 */
const traceroutes: PollTraceroute[] = [720, 7200, 14_400].map((agoS, i) => ({
  id: 41 - i, fromNodeNum: 0xa1b2c300, toNodeNum: 0xa1b2c301, fromNodeId: '!a1b2c300', toNodeId: KIFISIA,
  route: `[${0xa1b2c306}]`, routeBack: `[${0xa1b2c306}]`, snrTowards: '[18,-28]', snrBack: '[-26,20]',
  timestamp: NOW_MS - agoS * 1000, createdAt: NOW_MS - agoS * 1000, hopCount: 1,
}));

const unreadCounts: UnreadCountsData = { channels: { 0: 2, 1: 0, 2: 0 }, directMessages: { '!a1b2c302': 1 } };

/** `GET /api/messages/first-unread`: LongFast's oldest unread is Glyfada Beach's check-in (the "New" line). */
const firstUnread = { channels: { 0: (NOW_S - 900) * 1000 }, directMessages: { '!a1b2c302': (NOW_S - 240) * 1000 } };

/** `GET /api/device/tx-status?sourceId=`: the radio can send. */
const txStatus = { txEnabled: true, udpRelayEnabled: false, canTransmit: true };

function offer(nodeNum: number, channelName: string, agoS: number, hidden: 'dismissed' | 'muted' | null = null) {
  const at = NOW_MS - agoS * 1000;
  return {
    sourceId: SOURCE_IDS.g2, nodeNum, message: null, offerChannelName: channelName, hasChannelKey: true, offerChannelUseAead: null,
    offerRegion: null, offerPreset: null, hasOffer: true, firstSeenAt: at - 7_200_000, lastSeenAt: at,
    dismissedAt: hidden === 'dismissed' ? at : null, mutedAt: hidden === 'muted' ? at : null,
  };
}

/** `GET /api/sources/:id/beacon-offers?includeDismissed=true`: two pending, one dismissed, one muted. */
const beaconOffers = [
  offer(0xa1b2c303, 'Hiking-Athens', 600),
  offer(0xa1b2c304, 'Coast', 3600),
  offer(0xa1b2c305, 'West-Side', 86_400, 'dismissed'),
  offer(0xa1b2c308, 'Keratea-Ops', 172_800, 'muted'),
];

/**
 * `GET /api/messages/search?q=relay&sourceId=src-g2` (10-15 / 10-16): the first page of 31, where
 * each result sits (channel, or a DM), newest first.
 */
const searchResults = ([
  [101, 0xa1b2c303, BROADCAST, 0, 'Anyone hearing the Hymettus relay this morning?', 1680],
  [102, 0xa1b2c302, BROADCAST, 0, 'Relay is up, seeing it from the west side', 1620],
  [103, 0xa1b2c301, '!a1b2c300', -1, 'Can you try the relay at noon?', 5_400],
  [104, 0xa1b2c306, BROADCAST, 2, 'Relay rebooted at 07:40, should be stable now', 45_000],
  [105, 0xa1b2c305, BROADCAST, 1, 'Summit tomorrow, I will bring the spare relay battery', 180_000],
] as const).map(([n, fromNum, toNodeId, channelId, text, agoS]) => ({
  id: `${SOURCE_IDS.g2}_${fromNum}_${n}`, text, fromNodeId: `!${fromNum.toString(16).padStart(8, '0')}`, fromNodeNum: fromNum,
  toNodeId, channel: channelId, timestamp: NOW_MS - agoS * 1000, source: 'standard' as const,
}));

/**
 * `GET /api/sources/src-g2/activity` (c-home-e4 / e6), newest first: three today (between
 * midnight and now, so always today), two yesterday. Other devices have none (e5).
 */
const OURS = (n: number) => `${SOURCE_IDS.g2}_${0xa1b2c300}_${n}`;
const today = (f: number) => Math.round(MIDNIGHT + (NOW_MS - MIDNIGHT) * f);
const WELCOME = 'Welcome back! Hearing you direct from Kifisia';
const activity: Record<string, ActivityItem[]> = {
  [SOURCE_IDS.g2]: [
    { kind: 'reply', id: `${SOURCE_IDS.g2}_${0xa1b2c305}_201`, targetMessageId: OURS(6), targetText: WELCOME,
      conversation: { type: 'channel', channel: 0 }, fromId: '!a1b2c305', fromName: 'Marousi Mobile',
      text: 'Yes, loud and clear from Marousi', timestamp: today(0.9) },
    { kind: 'reaction', id: `reaction:${OURS(6)}`, targetMessageId: OURS(6), conversation: { type: 'channel', channel: 0 },
      fromId: '!a1b2c302', fromName: 'Athens Rover', text: WELCOME, timestamp: today(0.8),
      reactions: [
        { emoji: '👍', count: 2, fromNames: ['Athens Rover', 'Glyfada Beach'] },
        { emoji: '📡', count: 1, fromNames: ['Lycabettus Repeater'] },
      ] },
    { kind: 'mention', id: `${SOURCE_IDS.g2}_${0xa1b2c304}_202`, targetMessageId: null,
      conversation: { type: 'channel', channel: 2 }, fromId: '!a1b2c304', fromName: 'Piraeus Base',
      text: '@!a1b2c300 are you hearing the Hymettus relay?', timestamp: today(0.7) },
    { kind: 'reply', id: `${SOURCE_IDS.g2}_${0xa1b2c301}_203`, targetMessageId: OURS(10), targetText: 'Back on LongFast later?',
      conversation: { type: 'dm', peerId: KIFISIA }, fromId: KIFISIA, fromName: 'Kifisia Rooftop',
      text: 'Try LongFast, MediumFast is quiet here', timestamp: MIDNIGHT - 19_200_000 },
    { kind: 'reaction', id: `reaction:${OURS(4)}`, targetMessageId: OURS(4), conversation: { type: 'channel', channel: 1 },
      fromId: '!a1b2c306', fromName: 'Hymettus Relay', text: 'gauntlet test 1', timestamp: MIDNIGHT - 28_500_000,
      reactions: [{ emoji: '✅', count: 1, fromNames: ['Hymettus Relay'] }] },
  ],
};

const unreadBySource: UnreadBySourceData = {
  sources: { [SOURCE_IDS.g2]: { directMessages: 1 }, [SOURCE_IDS.heltec]: { directMessages: 2 } },
};

/**
 * `GET /api/sources/src-g2/neighbor-info` (15-09), as the server enriches it: Hymettus Relay and
 * Kifisia Rooftop hear each other over RF; Athens Rover hears Piraeus Base over MQTT, one way.
 */
const neighborInfo: Array<EnrichedNeighborInfo & { reverseSnr: number | null; reverseTimestamp: number | null }> = [
  { nodeNum: 0xa1b2c306, neighborNodeNum: 0xa1b2c301, snr: 4.5, timestamp: NOW_MS - 360_000, createdAt: NOW_MS - 360_000,
    nodeId: '!a1b2c306', nodeName: 'Hymettus Relay', neighborNodeId: '!a1b2c301', neighborName: 'Kifisia Rooftop',
    bidirectional: true, reverseSnr: -2, reverseTimestamp: NOW_MS - 540_000, transportClass: 'rf',
    nodeLatitude: 37.9497, nodeLongitude: 23.8037, neighborLatitude: 38.0742, neighborLongitude: 23.8113 },
  { nodeNum: 0xa1b2c302, neighborNodeNum: 0xa1b2c304, snr: -6.5, timestamp: NOW_MS - 1_320_000, createdAt: NOW_MS - 1_320_000,
    nodeId: '!a1b2c302', nodeName: 'Athens Rover', neighborNodeId: '!a1b2c304', neighborName: 'Piraeus Base',
    bidirectional: false, reverseSnr: null, reverseTimestamp: null, transportClass: 'mqtt',
    nodeLatitude: 37.9755, nodeLongitude: 23.7348, neighborLatitude: 37.9420, neighborLongitude: 23.6465 },
  // Kifisia Rooftop's own NeighborInfo report (the node page's Links tab, 15-04).
  { nodeNum: 0xa1b2c301, neighborNodeNum: 0xa1b2c306, snr: -2, timestamp: NOW_MS - 540_000, createdAt: NOW_MS - 540_000,
    nodeId: '!a1b2c301', nodeName: 'Kifisia Rooftop', neighborNodeId: '!a1b2c306', neighborName: 'Hymettus Relay',
    bidirectional: true, reverseSnr: 4.5, reverseTimestamp: NOW_MS - 360_000, transportClass: 'rf',
    nodeLatitude: 38.0742, nodeLongitude: 23.8113, neighborLatitude: 37.9497, neighborLongitude: 23.8037 },
];

/** `GET /api/poll?sourceId=src-g2`: a full (non-delta) reply. */
const poll: PollData = {
  connection: { connected: true, nodeResponsive: true, configuring: false, userDisconnected: false },
  nodes,
  messages,
  unreadCounts,
  channels,
  telemetryNodes: { nodes: ['!a1b2c300', '!a1b2c301'], weather: ['!a1b2c308'], estimatedPosition: [], pkc: ['!a1b2c301'] },
  config,
  deviceConfig: { basic: { nodeId: '!a1b2c300', nodeAddress: '192.168.1.40' }, lora: { modemPreset: 0, hopLimit: 3 } },
  traceroutes: traceroutes.map(({ id: _id, ...row }) => row),
  deviceNodeNums: [0xa1b2c300],
};

/** Kifisia Rooftop as Athens MQTT heard it: the Copy NodeInfo donor (15-05). */
const copyCandidates = [{
  sourceId: SOURCE_IDS.mqtt, sourceName: 'Athens MQTT', sourceType: 'mqtt_broker',
  node: { nodeNum: 0xa1b2c301, nodeId: '!a1b2c301', longName: 'Kifisia Rooftop', shortName: 'KIF', hwModel: 4, role: 2,
    macaddr: null, publicKey: 'Kx4pZb0v1cS9mQ2yR7tW3eLh8uN6aJdF0gPi5oVk9w2Q=', hasPKC: true, firmwareVersion: '2.7.15',
    updatedAt: NOW_MS - 360_000, lastHeard: NOW_S - 360 },
  fieldsFilled: 7, totalFields: 8,
}];

/** The merge dry run for Kifisia's renumbering (15-06, 15-19): a manual pairing, too large to undo. */
const mergePreview: MergePreview = {
  sourceId: SOURCE_IDS.g2, fromNodeNum: 0x7e01b2c4, toNodeNum: 0xa1b2c301, fromNodeId: '!7e01b2c4', toNodeId: '!a1b2c301',
  entries: [
    { table: 'messages', column: 'fromNodeNum', action: 'rekey', rows: 412 },
    { table: 'telemetry', column: 'nodeNum', action: 'rekey', rows: 18_904 },
    { table: 'positions', column: 'nodeNum', action: 'rekey', rows: 2_153 },
    { table: 'neighbor_info', column: 'neighborNum', action: 'dropCollision', rows: 2 },
    { table: 'nodes', column: 'nodeNum', action: 'deleteNodeRow', rows: 1 },
  ],
  totalRowsRekeyed: 21_469, totalRowsDropped: 3, journalPkCount: 0, undoable: false,
  undoBlockedReason: 'Too many rows to journal', notRekeyed: [{ table: 'estimated_positions', reason: 'Global by design; regenerated on the next run.' }],
  warnings: ['The retired node was last heard 5 days ago; anything it sends from now on gets a new entry.'],
  detectionBasis: 'manual',
};

/**
 * Station G2's waypoints (map editing, 15-07 / 15-08 / 15-23 / 15-24): Trailhead is its own, on
 * LongFast at hop limit 3, with a circle-and-box geofence; Lycabettus summit is locked to another node.
 */
const waypoints: Waypoint[] = [
  { sourceId: SOURCE_IDS.g2, waypointId: 101, ownerNodeNum: 0xa1b2c300, latitude: 37.9762, longitude: 23.7398,
    expireAt: null, lockedTo: null, name: 'Trailhead', description: 'Meet 08:00 Sat at the trailhead',
    iconCodepoint: 0x26fa, iconEmoji: '\u26FA', isVirtual: false, channel: 0, rebroadcastIntervalS: 1800, hopLimit: 3,
    geofenceRadiusM: 400, boundingBox: { west: 23.735, south: 37.9724, east: 23.7446, north: 37.98 },
    notifyOnEnter: true, notifyOnExit: false, notifyFavoritesOnly: true,
    lastBroadcastAt: NOW_S - 600, firstSeenAt: NOW_S - 86_400, lastUpdatedAt: NOW_S - 600 },
  { sourceId: SOURCE_IDS.g2, waypointId: 102, ownerNodeNum: 0xa1b2c307, latitude: 37.9819, longitude: 23.7432,
    expireAt: null, lockedTo: 0xa1b2c307, name: 'Lycabettus summit', description: '',
    iconCodepoint: 0x26f0, iconEmoji: '\u26F0', isVirtual: false, channel: 0, rebroadcastIntervalS: null, hopLimit: null,
    lastBroadcastAt: null, firstSeenAt: NOW_S - 7200, lastUpdatedAt: NOW_S - 7200 },
];

/** Athens MQTT's send over MQTT with no radio (#4305): off, as by default; a test turns it on. */
const mqttNative: MqttNativeStatus = {
  sourceId: SOURCE_IDS.mqtt, enabled: false, readiness: { ok: true },
  identity: { nodeNum: 0x0e57a7e1, nodeId: '!0e57a7e1', publicKey: 'fixture-public-key', longName: 'MeshMonitor a7e1', shortName: 'a7e1', lastNodeInfoAt: null },
  identityBlocker: null,
  config: { hopLimit: 3, maxPerMinute: 6, maxPerHour: 60, longName: '', shortName: '', rootTopic: null, announceChannelId: null },
  rootTopicHint: 'msh/EU_868/GR', effectiveRootTopic: 'msh/EU_868/GR',
  limits: { hardMaxPerMinute: 6, hardMaxPerHour: 60, maxHopLimit: 7, nodeInfoIntervalMs: 10_800_000, longNameMaxBytes: 24, shortNameMaxBytes: 4 },
};

export const athensFixture = {
  waypoints,
  mqttNative,
  sources,
  statuses,
  unifiedStatus,
  authStatus,
  config,
  userPreferences,
  settings,
  layoutUsage,
  nodes,
  channels,
  messages,
  telemetry,
  roverTrack,
  unreadCounts,
  unreadBySource,
  poll,
  txStatus,
  beaconOffers,
  firstUnread,
  traceroutes,
  messageEvents,
  translation,
  searchResults,
  activity,
  neighborInfo,
  copyCandidates,
  mergePreview,
};
