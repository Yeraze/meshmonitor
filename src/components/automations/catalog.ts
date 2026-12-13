/**
 * Builder catalog (#3653) — metadata driving the IFTTT/Maintainerr-style form.
 *
 * Each block type declares the param fields the builder renders. This is UI
 * metadata only; the engine validates the resulting graph server-side. Field
 * `kind` maps to an input renderer in AutomationBuilder.
 */
import { CLOCK_OUT_OF_SYNC_DEFAULT_SECONDS, CLOCK_OUT_OF_SYNC_MIN_SECONDS, CLOCK_OUT_OF_SYNC_MAX_SECONDS } from '../../utils/clockOutOfSync';
import { MESHCORE_MAX_TEXT_BYTES } from '../../utils/meshcoreMessageLimits';
import { MESHTASTIC_MAX_TEXT_BYTES, SPLIT_MAX_PARTS, SPLIT_PART_GAP_MS } from '../../utils/messageSplitLimits';
import { HOP_COUNT_EMOJIS, HOP_EMOJI_MAX, MQTT_SOURCE_EMOJI } from '../../utils/hopEmoji';

export type FieldKind = 'text' | 'number' | 'nodeNum' | 'textarea' | 'select' | 'checkbox' | 'variable' | 'emoji' | 'fieldselect' | 'sourceMulti' | 'sendSourceMulti' | 'channelMulti' | 'geofence' | 'scriptselect' | 'regionSelect' | 'nodeMulti' | 'automationSelect' | 'meshtasticSourceSelect' | 'senderNameSelect' | 'forwardingSourceSelect' | 'resultTarget' | 'tracePaths' | 'datetimeLocal' | 'timeZone';

export interface FieldOpt { value: string; label: string; }
export interface FieldGroup { label: string; options: FieldOpt[]; }

export interface FieldDef {
  name: string;
  label: string;
  kind: FieldKind;
  options?: FieldOpt[];
  /** Grouped options for `fieldselect` (event / node / telemetry). Computed at render time. */
  groups?: FieldGroup[];
  placeholder?: string;
  /** Value defaultParams() seeds on a NEW block (#6566). Saved rules keep what they have. */
  initial?: unknown;
  /**
   * Optional per-trigger placeholders for tokenised message fields. When the
   * current WHEN trigger matches a key, that string wins over `placeholder`.
   */
  placeholderByTrigger?: Record<string, string>;
  /**
   * The placeholder is a complete, usable template, not an example (#5697):
   * while the field is empty the builder offers "Use suggested template",
   * which copies it in as the real value.
   */
  suggestTemplate?: boolean;
  help?: string;
  /**
   * `select` only: the option shown when the param is ABSENT (a block saved
   * before the field existed), so the UI shows what the server will actually
   * do instead of the browser's first option. New blocks are still seeded with
   * the first option by defaultParams().
   */
  absentValue?: string;
  /** `select` only: a warning rendered next to the control while the (effective) value matches a key. */
  warningByValue?: Record<string, string>;
  /** `select` / `number` / `tracePaths`: a warning shown next to the control whatever its value (for `select`, used when no `warningByValue` entry matches). */
  warning?: string;
  advanced?: boolean;
  /** This `text`/`textarea` field accepts `{{ }}` tokens → highlight + typo-check. */
  tokens?: boolean;
  /**
   * The engine resolves only `{{ var.* }}` in this field (identity fields a
   * mesh message must not steer). The builder flags `{{ steps.* }}` here (#5636).
   */
  varsOnly?: boolean;
  /**
   * Restrict a source/channel picker (`sourceMulti` / `sendSourceMulti` /
   * `channelMulti`) to one protocol's options. `'meshcore'` shows only MeshCore
   * sources/channels; `'meshtastic'` shows everything that is NOT MeshCore
   * (native Meshtastic + MQTT bridge/broker, which are Meshtastic-protocol).
   * Omitted = show all. Used by the MT↔MC Bridge template so the "Meshtastic"
   * pickers don't list MeshCore options and vice-versa. `'reticulum'` shows only
   * Reticulum (LXMF) sources (#6776); Reticulum has no channels.
   */
  protocolFilter?: 'meshtastic' | 'meshcore' | 'reticulum';
  /**
   * `channelMulti` only: a warning shown while any picked channel uses its own
   * key (encryption `secure` or `mixed`, not the default key or none). Used by
   * the LXMF forward templates (#6776): forwarded text leaves the channel's
   * encryption.
   */
  warningWhenEncrypted?: string;
  /**
   * Render this field only when a sibling param matches. Omitted = always shown.
   * Declarative (not a predicate function) so the catalog stays serialisable data.
   */
  showIf?: {
    field: string;
    equals?: unknown;
    notEquals?: unknown;
    /** Visible only when the sibling param is one of these values. */
    oneOf?: unknown[];
    /** Hidden when the sibling param is one of these values. */
    noneOf?: unknown[];
    /** Visible only when the sibling param is truthy (`true`) / falsy (`false`).
     *  Covers "a number field that is unset, blank, or 0" in one operator (#4340 Phase 2). */
    truthy?: boolean;
  };
}

/** Resolve the placeholder shown for a field under the current WHEN trigger. */
export function fieldPlaceholder(field: FieldDef, triggerType: string): string | undefined {
  return field.placeholderByTrigger?.[triggerType] ?? field.placeholder;
}

/** Should this field render, given the block's current params? Pure — unit-tested without React. */
export function fieldVisible(field: FieldDef, params: Record<string, unknown>): boolean {
  const c = field.showIf;
  if (!c) return true;
  const v = params[c.field];
  if ('equals' in c && v !== c.equals) return false;
  if ('notEquals' in c && v === c.notEquals) return false;
  if (c.oneOf && !c.oneOf.includes(v)) return false;
  if (c.noneOf && c.noneOf.includes(v)) return false;
  // Boolean(v) covers undefined / '' / 0 / false uniformly. Known, harmless
  // wart: the string '0' is truthy — it only shows an extra select.
  if (c.truthy !== undefined && Boolean(v) !== c.truthy) return false;
  return true;
}

export interface BlockDef {
  type: string;
  label: string;
  description: string;
  fields: FieldDef[];
}

const COOLDOWN: FieldDef = {
  name: 'cooldownSeconds', label: 'Cooldown (seconds)', kind: 'number', advanced: true,
  placeholder: '0', help: 'Minimum seconds between firings — an anti-spam throttle. 0 = no limit.',
};

/**
 * trigger.telemetry's cooldown. The engine raises any shorter cooldown to one
 * hour per node (TELEMETRY_TRIGGER_MIN_COOLDOWN_SECONDS in
 * src/types/automation.ts), so the field says so next to the input.
 */
export const TELEMETRY_COOLDOWN_NOTE = 'Telemetry triggers are limited to once per node per hour.';

const TELEMETRY_COOLDOWN: FieldDef = {
  ...COOLDOWN,
  placeholder: '3600',
  help: `Minimum seconds between firings. ${TELEMETRY_COOLDOWN_NOTE} A shorter value (or 0) is raised to 3600 seconds per node; a longer one is kept.`,
};

/**
 * Hash width for the path-hash collision triggers (#6803). Values mirror
 * parsePathHashCollisionWidth in src/types/automation.ts; 'source' is first so a
 * new block defaults to the source's own width, as the Security tab does.
 */
const PATH_HASH_WIDTH_FIELD: FieldDef = {
  name: 'width', label: 'Hash width', kind: 'select',
  help: 'Which routing hash width to watch. “The source’s width” follows the source’s default path-hash size, the same width the Security tab shows.',
  options: [
    { value: 'source', label: 'The source’s width' },
    { value: '1', label: '1 byte' },
    { value: '2', label: '2 bytes' },
    { value: '3', label: '3 bytes' },
  ],
};

const COOLDOWN_SCOPE: FieldDef = {
  name: 'cooldownScope', label: 'Cooldown applies to', kind: 'select', advanced: true,
  // Values mirror CooldownScope in src/types/automation.ts. Kept as literals so
  // this frontend catalog keeps its zero dependency on the server-side types
  // module (the same call Phase 1 made for action.tapback's emojiMode).
  // 'automation' MUST be first: defaultParams() seeds a select's first option,
  // so a newly added trigger block gets the pre-4.14 behaviour.
  options: [
    { value: 'automation', label: 'The whole automation (one shared timer)' },
    { value: 'node', label: 'Each node separately' },
    { value: 'sourceNode', label: 'Each node, per source' },
  ],
  // Only meaningful once a cooldown is actually set.
  showIf: { field: 'cooldownSeconds', truthy: true },
  help: 'The whole automation: one timer for the rule — on a busy channel, answering one node suppresses the answer to the next. Each node separately: every sending/subject node gets its own timer, which is what you want for a range-test responder. Each node, per source: the same node heard via two sources cools down independently. Triggers with no subject node (Schedule, System, MeshCore channel messages) fall back to one shared timer.',
};

// ─── Triggers (WHEN) ─────────────────────────────────────────────────────────

/**
 * Hop-limit override field (#5121), shared by action.sendMessage and
 * action.tapback. 'inherit' (the default, and what an absent param means) keeps
 * the node's own hop limit. The send path caps any value at that node's
 * configured hop limit, so this can only shorten reach — the help text says so,
 * because an option that silently has no effect would otherwise look broken.
 */
const HOP_LIMIT_FIELD: FieldDef = {
  name: 'hopLimit', label: 'Hop limit', kind: 'select', advanced: true,
  options: [
    { value: 'inherit', label: "Inherit (the node's own hop limit)" },
    { value: '0', label: '0 — local only, no relay' },
    ...[1, 2, 3, 4, 5, 6, 7].map((n) => ({ value: String(n), label: String(n) })),
  ],
  help: "Meshtastic only. Capped at the sending node's own hop limit, so this can only shorten how far the message travels, never extend it. 0 keeps it to nodes that hear this radio directly: it is sent once with no delivery confirmation and no resend, because the firmware only honors a zero hop limit on a send that does not ask for an ACK.",
};

/**
 * Hop limit for action.broadcastWaypoint (#5482). Same values and clamp as
 * {@link HOP_LIMIT_FIELD}, but always visible and always warning: a waypoint is
 * a broadcast, so its hop limit is the only thing bounding how many nodes
 * rebroadcast it. Waypoints are broadcasts with no ACK, so the zero-hop ACK
 * caveat in HOP_LIMIT_FIELD does not apply.
 */
export const WAYPOINT_HOP_LIMIT_WARNING =
  'Every node within this many hops rebroadcasts the waypoint. On a 30-node mesh at 3 hops one send is about 30 transmissions (~30 s of channel time). Use the lowest value that reaches the area you need; 0 reaches only nodes that hear this radio directly.';

const WAYPOINT_HOP_LIMIT_FIELD: FieldDef = {
  ...HOP_LIMIT_FIELD,
  advanced: false,
  warning: WAYPOINT_HOP_LIMIT_WARNING,
  help: "Capped at the sending node's own hop limit, so this can only shorten how far the waypoint travels, never extend it. Inherit uses the node's configured hop limit.",
};

export const TRIGGERS: BlockDef[] = [
  {
    type: 'trigger.message',
    label: 'A message is received',
    description: 'Fires when a text message arrives.',
    fields: [
      { name: 'textContains', label: 'Text contains', kind: 'text', placeholder: 'e.g. ping', help: 'Case-insensitive substring match. Leave blank to match any text.' },
      // The field directly above says "Case-insensitive substring match", so
      // silence here reads as "same rules apply". It is not: messageMatchesFilter
      // lower-cases both sides for textContains and matches the regex against
      // raw text (triggerContext.ts). #4509 documented this on the
      // `condition.string` block and missed the trigger, which is the surface
      // most users actually reach for.
      {
        name: 'regex', label: 'Text matches regex', kind: 'text',
        placeholder: 'e.g. (?i)^(test|ping)', advanced: true,
        help: 'A regular expression matched against the message text. '
          + 'Case-sensitive, unlike "Text contains" above — prefix with (?i) to ignore case, e.g. (?i)^(test|ping).',
      },
      // #6449: Meshtastic `is_automation` bit (Data.bitfield bit 2). 'human' MUST
      // be first: defaultParams() seeds it, so a NEW rule ignores bot traffic by
      // default (a bot-to-bot loop guard). A rule saved before this field existed
      // has no param and the engine treats it as 'any' (absentValue).
      {
        name: 'senderKind', label: 'Sent by', kind: 'select',
        options: [
          { value: 'human', label: 'People only (skip automated messages)' },
          { value: 'any', label: 'Anyone' },
          { value: 'automation', label: 'Automations only' },
        ],
        absentValue: 'any',
        warningByValue: {
          any: 'A rule that replies to automated messages can answer another bot, which answers back. Set a cooldown.',
          automation: 'A rule that replies to automated messages can answer another bot, which answers back. Set a cooldown.',
        },
        help: 'Meshtastic senders can flag a message as sent by a bot or script. The flag is self-reported; a message without it, and every MeshCore or Reticulum message, counts as sent by a person.',
      },
      { name: 'channels', label: 'On channels', kind: 'channelMulti', advanced: true, help: 'Match messages that arrive on ANY of these channels (unified by name across your sources). An OR-list — leave none to match any channel. When set, this overrides the single-channel fields below.' },
      { name: 'channelName', label: 'On channel (name)', kind: 'text', placeholder: 'any', advanced: true, help: 'Match by channel name (case-insensitive) — portable across sources where the same channel sits in a different slot. Preferred over the channel # below. Ignored when "On channels" above is set.' },
      { name: 'channel', label: 'On channel #', kind: 'number', placeholder: 'any', advanced: true, help: 'Match by raw channel index. Note: the same channel can be a different index on different sources — use the name above for cross-source automations. Ignored when "On channels" above is set.' },
      { name: 'from', label: 'From node #', kind: 'number', placeholder: 'any', advanced: true, help: 'Only fire for messages from this node number.' },
      {
        name: 'includeMeshCoreReactions', label: 'Also fire on MeshCore reactions', kind: 'checkbox', advanced: true,
        warning: 'A reaction is one tap for the sender. A rule that sends a message for each one can flood a channel; set a cooldown.',
        help: 'Off: a MeshCore emoji reaction never fires this rule. On: it fires with the emoji as the text and trigger.isTapback = 1. Meshtastic tapbacks always fire; filter them with trigger.isTapback.',
      },
      COOLDOWN,
      COOLDOWN_SCOPE,
      // `includeSelf` (bypasses the engine's #3914 self-origin guard, #4694) is
      // deliberately NOT a field here, same as `rateLimit` (also trigger.message-
      // only and also absent from this list) — both are template-internal params
      // set directly by bridge.ts, not general builder options. Exposing
      // `includeSelf` as a checkbox would let a user re-create the self-reply
      // loop #3914 exists to prevent; don't add one without a loop-safety story
      // for whatever automation would use it.
    ],
  },
  {
    type: 'trigger.nodeDiscovered',
    label: 'A new node is discovered',
    description: 'Fires the first time a source hears a node live (Meshtastic and MeshCore). Device syncs on connect never fire it. A node deleted and heard again counts as new.',
    fields: [COOLDOWN, COOLDOWN_SCOPE],
  },
  {
    type: 'trigger.nodeUpdated',
    label: 'A node is updated',
    description: "Fires when a node's info changes (name, role, position…). MeshCore: only on a changed name, position, node type or path.",
    fields: [COOLDOWN, COOLDOWN_SCOPE],
  },
  {
    type: 'trigger.telemetry',
    label: 'Telemetry is received',
    description: 'Fires on a telemetry reading.',
    fields: [
      {
        name: 'telemetryType', label: 'Metric', kind: 'select', help: 'Only fire for this metric. Leave as "Any".',
        options: [
          { value: '', label: 'Any' },
          { value: 'batteryLevel', label: 'Battery level (%)' },
          { value: 'voltage', label: 'Voltage' },
          { value: 'temperature', label: 'Temperature' },
          { value: 'channelUtilization', label: 'Channel utilization' },
          { value: 'airUtilTx', label: 'Air util TX' },
          { value: 'noiseFloor', label: 'Noise floor (dBm) — local node only' },
        ],
      },
      TELEMETRY_COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.meshBeacon',
    label: 'A MeshBeacon is received',
    description: 'Fires on a MeshBeacon broadcast from another node (firmware 2.8+).',
    fields: [
      {
        name: 'messageContains', label: 'Text contains', kind: 'text',
        help: 'Only fire when the beacon text contains this (case-insensitive). Leave blank for any beacon.',
      },
      {
        name: 'requireOffer', label: 'Only beacons offering a network', kind: 'checkbox',
        help: 'Ignore text-only beacons — fire only when the beacon advertises a channel, region, or preset.',
      },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.schedule',
    label: 'On a schedule',
    description: 'Fires on a cron schedule (no mesh event). Add a start and end to run it only during an event.',
    fields: [
      {
        name: 'cron', label: 'Cron expression', kind: 'text', placeholder: '0 * * * *',
        // SCHEDULE_MIN_INTERVAL_MINUTES in src/types/scheduleWindow.ts; the server enforces it at save.
        help: 'Standard 5-field cron, e.g. "0 * * * *" = top of every hour, "*/30 * * * *" = every 30 minutes. Fastest allowed: every 5 minutes. Each fire sends to every chosen channel on every chosen source, so a short interval uses a lot of airtime.',
      },
      { name: 'startAt', label: 'Start (optional)', kind: 'datetimeLocal', help: 'The rule does not fire before this. Leave blank to start now.' },
      { name: 'endAt', label: 'End (optional)', kind: 'datetimeLocal', help: 'The rule does not fire at or after this, and turns itself off when it passes. Leave blank to run until you turn it off.' },
      { name: 'timezone', label: 'Time zone', kind: 'timeZone', help: 'Zone the cron, start and end are read in, e.g. America/New_York. Blank = the server\'s zone (often UTC in Docker). Required with a start or end.' },
    ],
  },
  {
    type: 'trigger.system',
    label: 'A system event',
    description: 'Fires on a MeshMonitor system event.',
    fields: [
      {
        name: 'event', label: 'Event', kind: 'select',
        options: [
          { value: 'bootup', label: 'System start (MeshMonitor started)' },
          { value: 'source-connected', label: 'Source came online' },
          { value: 'source-disconnected', label: 'Source went offline' },
          { value: 'upgrade-available', label: 'Upgrade available (new release detected)' },
        ],
      },
    ],
  },
  {
    type: 'trigger.geofence',
    label: 'A node enters/leaves a region',
    description: 'Fires when a node crosses a geofence (checked on position updates). Draw a circle or polygon region on the map.',
    fields: [
      {
        name: 'event', label: 'Event', kind: 'select',
        options: [
          { value: 'enter', label: 'Enters the region' },
          { value: 'exit', label: 'Leaves the region' },
          { value: 'dwell', label: 'Moves while inside the region' },
        ],
      },
      { name: 'shape', label: 'Region', kind: 'geofence', help: 'Draw a circle (center + radius) or a polygon on the map, or anchor the fence to a waypoint so it follows the waypoint when it moves.' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.becameMobile',
    label: 'A watched node becomes mobile',
    description: 'Fires when a hand-selected node flips from stationary to mobile (MeshMonitor’s >100 m position-history heuristic). Useful for tamper / theft alerts on fixed sites.',
    fields: [
      { name: 'nodeNums', label: 'Watch nodes', kind: 'nodeMulti', help: 'Pick the nodes to watch. Stationary nodes (mobile = 0) are listed first with a Stationary badge.' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.becameLikelyAircraft',
    label: 'A node becomes a likely aircraft',
    description: 'Fires once when a node’s reported altitude puts it more than the source’s AGL threshold above the terrain (or above the MSL fallback when terrain elevation is unavailable). Sends nothing to the mesh; fires again only after the node drops back below the threshold. Meshtastic only. A wide MQTT feed can see many aircraft at once — narrow it with “Source is one of…”.',
    fields: [
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.leftHome',
    label: 'A watched node leaves its home position',
    description: 'Fires when a hand-selected node moves farther than a threshold from its home/anchor position. Home is seeded from position-history inliers when available (else the first live fix), then gently averaged while within half the threshold. Use “Reset homes from history” on a saved automation to clear and re-seed. Default threshold is 300 m.',
    fields: [
      { name: 'nodeNums', label: 'Watch nodes', kind: 'nodeMulti', help: 'Pick the nodes to watch. Stationary nodes (mobile = 0) are listed first with a Stationary badge.' },
      { name: 'thresholdMeters', label: 'Threshold (meters)', kind: 'number', placeholder: '300', help: 'Alert when the node is farther than this many metres from its home position. Default 300. History seeding and live refine both use half this distance as the inlier / average radius.' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.nodeStale',
    label: 'A node goes silent (heartbeat lost)',
    description: 'Fires once when a node has not been heard for longer than the threshold — a health/heartbeat alert. There is no packet to react to here, so silence is checked on a periodic tick (about once a minute) against every node on every source; narrow it with a “Source is one of…” condition. Works for Meshtastic and MeshCore. It will not fire again for that node until it is heard and then goes silent once more.',
    fields: [
      { name: 'staleAfterMinutes', label: 'Silent for (minutes)', kind: 'number', placeholder: '60', help: 'Fire when the node has not been heard for this many minutes. Silence is polled on a ~1-minute tick, so expect up to a minute of detection lag.' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.nodeOnline',
    label: 'A silent node is heard again (recovery)',
    description: 'Fires once when a node that had been silent longer than the threshold is heard again — the recovery counterpart to “A node goes silent”. Works for Meshtastic and MeshCore.',
    fields: [
      { name: 'staleAfterMinutes', label: 'Was silent for (minutes)', kind: 'number', placeholder: '60', help: 'How long the node must have been silent to count as recovered when next heard. Match this to the value on your paired “goes silent” rule.' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.nodeRebooted',
    label: 'A node reboots unexpectedly',
    description: 'Fires when a node’s uptime counter resets — the sign of an unexpected restart. Detected from the uptime telemetry a node already reports, by comparing each new reading against the last stored one; there is no extra polling and no packet is sent. Meshtastic only for now. It never fires on the first uptime reading for a node (no prior to compare).',
    fields: [
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.nodePowerChanged',
    label: 'A node switches power source (mains ↔ battery)',
    description: 'Fires when a node crosses between external/USB power and battery power. Detected from the battery telemetry a node already reports, by comparing each new reading against the last stored one; there is no extra polling and no packet is sent. It never fires on the first battery reading for a node (no prior to compare). On Meshtastic this uses the firmware’s convention (a battery value above 100% means powered); note that above 100 conflates “on USB / no battery” with “charging”, so it is a powered-state signal, not a clean “on wall power” flag. EXPERIMENTAL on MeshCore: the firmware has no powered flag, so this is a heuristic derived from battery voltage (≥ 4.2 V is treated as powered). A full or charging battery reads ~4.2 V and looks identical to wall power, so false “lost”/“restored” alerts are expected on MeshCore.',
    fields: [
      {
        name: 'direction', label: 'Direction', kind: 'select',
        help: 'Which transition to fire on. “Either” covers both losing and regaining external power.',
        options: [
          { value: 'either', label: 'Either direction' },
          { value: 'lost', label: 'Lost external power (now on battery)' },
          { value: 'restored', label: 'Regained external power' },
        ],
      },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.clockOutOfSync',
    label: 'A node’s clock is out of sync',
    description: 'Fires when a node’s clock is off by more than the threshold on two samples in a row, and again only after a sample in sync. MeshMonitor measures this passively, so no packet is sent: from MeshCore adverts it already hears (and the attached device’s own clock), and from live Meshtastic LoRa telemetry and position packets. A MeshCore repeater whose clock was never set reads “Clock not set”; a Meshtastic node with no clock is skipped. The firmware refuses to move a clock backwards, so only a clock that is behind can be fixed by a time sync. Meshtastic MQTT sources are not sampled.',
    fields: [
      { name: 'thresholdSeconds', label: 'Off by more than (seconds)', kind: 'number', placeholder: String(CLOCK_OUT_OF_SYNC_DEFAULT_SECONDS), help: `Whole seconds, ${CLOCK_OUT_OF_SYNC_MIN_SECONDS} to ${CLOCK_OUT_OF_SYNC_MAX_SECONDS}. The floor covers relay delay and a repeater clock that reads to the minute.` },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.batteryTrend',
    label: 'A node’s battery is steadily draining',
    description: 'Fires when a node’s battery level falls by at least the given amount across a lookback window — the “solar node losing charge / not charging” alert. Computed from the battery-level telemetry a node already reports; battery history is checked on a slow periodic tick (about every 15 minutes) against every Meshtastic node on every source, so narrow it with a “Source is one of…” condition. It fires once per decline and re-arms only after the battery recovers (net drop back under the threshold). Meshtastic only — MeshCore has no battery history. Heuristic note: the protocol carries no charge-state field, so a falling level is a proxy for “not charging”, not a certainty — it can false-alarm under heavy load and does not know day from night.',
    fields: [
      { name: 'windowHours', label: 'Lookback window (hours)', kind: 'number', placeholder: '12', help: 'How far back to compare the battery level. A longer window smooths out brief load spikes but reacts more slowly.' },
      { name: 'minDropPercent', label: 'Minimum drop (percentage points)', kind: 'number', placeholder: '20', help: 'Fire when the battery level fell by at least this many points across the window (e.g. 80% → 55% is a 25-point drop).' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.neighborAdded',
    label: 'A repeater gains a confirmed new neighbour (MeshCore)',
    description: 'Fires once when a repeater’s neighbour table lists a node it did not list before, and the node is still there after the confirmation time. It watches the neighbour table MeshMonitor already polls, so it sends nothing to the mesh. The first poll of a repeater only records what is already listed, so turning this on does not alert on existing neighbours. A neighbour that drops out before the time is up never alerts. Zero-hop repeaters only (firmware table). Needs neighbour polling: always on for Repeater sources; opt-in per node for Companion sources (top 10 strongest per poll, so weak neighbours may never confirm). {{ node.* }} describes the new neighbour.',
    fields: [
      { name: 'confirmHours', label: 'Confirm after (hours)', kind: 'number', placeholder: '72', help: 'How long a new neighbour must stay in the table before it counts. Whole hours, 6 to 336. Default 72.' },
      COOLDOWN,
      COOLDOWN_SCOPE,
    ],
  },
  {
    type: 'trigger.pathHashCollision',
    label: 'A path-hash collision is detected (MeshCore)',
    description: 'Fires when two or more repeaters / room servers start sharing a routing hash, or when another node joins a hash that already collides, so a route through that hash is ambiguous. It uses the same check as the Security tab (nodes heard within the “dead node” window) and reads only the stored contact list, so it sends nothing to the mesh. It runs a few seconds after contacts update and on a 5-minute sweep. The first check of a source only records the collisions that already exist, so turning this on does not alert on them. MeshCore only. There is no subject node: use {{ trigger.hash }} and {{ trigger.nodeNames }}.',
    fields: [PATH_HASH_WIDTH_FIELD, COOLDOWN, COOLDOWN_SCOPE],
  },
  {
    type: 'trigger.pathHashCollisionCleared',
    label: 'A path-hash collision clears (MeshCore)',
    description: 'Fires when a hash that collided no longer does: a colliding node changed key, was removed, or has not been heard within the “dead node” window. The counterpart to “A path-hash collision is detected”; {{ trigger.nodeNames }} lists the nodes that last shared the hash. Reads only the stored contact list, so it sends nothing to the mesh. MeshCore only.',
    fields: [PATH_HASH_WIDTH_FIELD, COOLDOWN, COOLDOWN_SCOPE],
  },
];

// ─── Comparison field registry (event / node / latest-telemetry) ─────────────

const SUBJECT_NODE_TRIGGERS = ['trigger.message', 'trigger.nodeDiscovered', 'trigger.nodeUpdated', 'trigger.telemetry', 'trigger.geofence', 'trigger.becameMobile', 'trigger.leftHome', 'trigger.meshBeacon', 'trigger.nodeStale', 'trigger.nodeOnline', 'trigger.nodeRebooted', 'trigger.nodePowerChanged', 'trigger.batteryTrend', 'trigger.becameLikelyAircraft', 'trigger.clockOutOfSync', 'trigger.neighborAdded'];
const hasSubjectNode = (t: string) => SUBJECT_NODE_TRIGGERS.includes(t);

// #5595: MeshCore contact facts on the node triggers. MeshCore has no node
// number, so the hydrated `node.*` fields below are empty for it.
const MESHCORE_NODE_EVENT_FIELDS: FieldOpt[] = [
  { value: 'hops', label: 'MeshCore: hops the advert took (0 = direct)' },
  { value: 'routeHops', label: 'MeshCore: hops on the stored route' },
  { value: 'ageMinutes', label: 'MeshCore: minutes since last heard' },
];
const MESHCORE_NODE_EVENT_STRING_FIELDS: FieldOpt[] = [
  { value: 'roleName', label: 'MeshCore: role (Companion / Repeater / Room Server / Sensor)' },
  { value: 'name', label: 'MeshCore: node name' },
];

const EVENT_NUMERIC: Record<string, FieldOpt[]> = {
  'trigger.message': [
    { value: 'hops', label: 'Hop count' }, { value: 'from', label: 'Sender node #' },
    { value: 'channel', label: 'Channel #' }, { value: 'snr', label: 'SNR' }, { value: 'rssi', label: 'RSSI' },
    // #4340 Phase 3: booleans compared as 1/0 (the engine's asNumber() coerces
    // them). Needed to express Auto-Acknowledge's {Channel,Direct} ×
    // {ZeroHop,MultiHop,Ip} matrix, where ZeroHop means hops == 0 AND NOT viaIp.
    { value: 'isDM', label: 'Is a direct message (1 = yes, 0 = channel)' },
    { value: 'isTapback', label: 'Is a tapback / reaction (1 = yes, 0 = no)' },
    { value: 'viaMqtt', label: 'Arrived via MQTT (1 = yes, 0 = RF)' },
    // #4340 Phase 4: derived, total (never NaN) form of the ZeroHop half of the
    // matrix above — computed via Auto-Acknowledge's own autoAckIsZeroHop() on
    // its own floored hop count, so a hopless packet (no hopStart) reads 1, not
    // NaN. See triggerContext.ts buildMessageContext for the derivation.
    { value: 'zeroHop', label: 'Direct RF, 0 hops (1 = yes; 0 = relayed, or via MQTT / UDP)' },
    // #5796: the matrix's IP row — 1 when the packet reached the node over MQTT
    // or multicast UDP. Same autoAckIsIp() the matrix uses; total, never NaN.
    { value: 'viaIp', label: 'Arrived over IP: MQTT or UDP (1 = yes, 0 = RF)' },
    // #4594: the TRANSPORT the message reached MeshMonitor by — whether its
    // source is an MQTT Bridge / MQTT Broker rather than a radio. Distinct from
    // `viaMqtt` above, which is the packet's own upstream relay flag and is
    // routinely 1 on messages our radio did receive over RF.
    { value: 'viaMqttSource', label: 'Came in via an MQTT source (1 = yes, 0 = over RF)' },
    // #6449: the sender's Meshtastic is_automation bit.
    { value: 'isAutomation', label: 'Sent by an automation (1 = yes, 0 = person or unknown)' },
  ],
  'trigger.telemetry': [{ value: 'value', label: 'Reading value' }, { value: 'nodeNum', label: 'Node #' }],
  'trigger.meshBeacon': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'hasOffer', label: 'Advertises a network (1 = yes, 0 = text only)' },
    { value: 'offerRegion', label: 'Offered region code' },
    { value: 'offerPreset', label: 'Offered modem preset' },
  ],
  'trigger.nodeUpdated': [{ value: 'nodeNum', label: 'Node #' }, ...MESHCORE_NODE_EVENT_FIELDS],
  'trigger.nodeDiscovered': [{ value: 'nodeNum', label: 'Node #' }, ...MESHCORE_NODE_EVENT_FIELDS],
  'trigger.nodeStale': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'ageMinutes', label: 'Minutes since last heard' },
    { value: 'staleAfterMinutes', label: 'Silence threshold (min)' },
  ],
  'trigger.nodeOnline': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'offlineDurationMinutes', label: 'Minutes offline' },
    { value: 'staleAfterMinutes', label: 'Silence threshold (min)' },
  ],
  'trigger.nodeRebooted': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'previousUptimeSeconds', label: 'Uptime before reset (s)' },
    { value: 'uptimeSeconds', label: 'Uptime after reset (s)' },
  ],
  'trigger.clockOutOfSync': [
    { value: 'offsetSeconds', label: 'Clock offset (s, positive = node is behind)' },
    { value: 'thresholdSeconds', label: 'Threshold (s)' },
  ],
  'trigger.nodePowerChanged': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'batteryLevel', label: 'Battery level (%, >100 = powered)' },
    { value: 'powered', label: 'Now powered (1 = external, 0 = battery)' },
    { value: 'previousPowered', label: 'Was powered (1 = external, 0 = battery)' },
  ],
  'trigger.batteryTrend': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'dropPercent', label: 'Observed drop (percentage points)' },
    { value: 'windowHours', label: 'Lookback window (hours)' },
    { value: 'minDropPercent', label: 'Drop threshold (points)' },
    { value: 'startLevel', label: 'Battery at window start (%)' },
    { value: 'latestLevel', label: 'Latest battery (%)' },
  ],
  'trigger.neighborAdded': [
    { value: 'snr', label: 'Neighbour SNR (dB)' },
    { value: 'confirmedAfterHours', label: 'Hours since first seen' },
    { value: 'sightings', label: 'Times seen' },
  ],
  'trigger.pathHashCollision': [
    { value: 'count', label: 'Colliding nodes' },
    { value: 'width', label: 'Hash width (bytes)' },
  ],
  'trigger.pathHashCollisionCleared': [
    { value: 'count', label: 'Nodes that last shared the hash' },
    { value: 'width', label: 'Hash width (bytes)' },
  ],
  'trigger.becameMobile': [{ value: 'nodeNum', label: 'Node #' }, { value: 'mobile', label: 'Mobile flag (1)' }, { value: 'previousMobile', label: 'Previous mobile flag' }],
  'trigger.becameLikelyAircraft': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'altitude', label: 'Altitude (m MSL)' },
    { value: 'heightAboveGround', label: 'Height above ground (m, AGL basis only)' },
    { value: 'groundElevation', label: 'Ground elevation (m)' },
    { value: 'thresholdM', label: 'Threshold crossed (m)' },
  ],
  'trigger.leftHome': [
    { value: 'nodeNum', label: 'Node #' },
    { value: 'distanceMeters', label: 'Distance from home (m)' },
    { value: 'thresholdMeters', label: 'Threshold (m)' },
    { value: 'latitude', label: 'Latitude' },
    { value: 'longitude', label: 'Longitude' },
    { value: 'homeLat', label: 'Home latitude' },
    { value: 'homeLon', label: 'Home longitude' },
  ],
};
const EVENT_STRING: Record<string, FieldOpt[]> = {
  'trigger.message': [
    { value: 'text', label: 'Message text' }, { value: 'fromId', label: 'Sender node id' }, { value: 'toId', label: 'Recipient node id' },
    { value: 'scopeName', label: 'MeshCore scope/region' },
    { value: 'reactionTargetText', label: 'MeshCore: text of the message reacted to' },
    { value: 'reactionTargetSender', label: 'MeshCore: sender of the message reacted to' },
  ],
  'trigger.telemetry': [{ value: 'telemetryType', label: 'Metric name' }],
  'trigger.clockOutOfSync': [
    { value: 'direction', label: 'Direction (behind / ahead / notSet)' },
    { value: 'sampleSource', label: 'Sample source (advert / device)' },
  ],
  'trigger.nodeUpdated': MESHCORE_NODE_EVENT_STRING_FIELDS,
  'trigger.nodeDiscovered': MESHCORE_NODE_EVENT_STRING_FIELDS,
  'trigger.neighborAdded': [
    { value: 'reporterName', label: 'Repeater name' },
    { value: 'reporterPublicKey', label: 'Repeater public key' },
    { value: 'neighborPublicKey', label: 'Neighbour public key' },
  ],
  'trigger.pathHashCollision': [
    { value: 'hash', label: 'Routing hash (hex)' },
    { value: 'nodeNames', label: 'Colliding node names' },
    { value: 'nodeKeys', label: 'Colliding public keys' },
  ],
  'trigger.pathHashCollisionCleared': [
    { value: 'hash', label: 'Routing hash (hex)' },
    { value: 'nodeNames', label: 'Node names that shared it' },
    { value: 'nodeKeys', label: 'Public keys that shared it' },
  ],
  'trigger.meshBeacon': [
    { value: 'message', label: 'Beacon text' },
    { value: 'offerChannelName', label: 'Offered channel name' },
  ],
  'trigger.system': [
    { value: 'event', label: 'System event' },
    { value: 'latestVersion', label: 'Latest version (upgrade event)' },
    { value: 'currentVersion', label: 'Current version (upgrade event)' },
    { value: 'reason', label: 'Reason / detail' },
  ],
};

// Subject-node fields (resolved from the hydrated node record).
const NODE_NUMERIC: FieldOpt[] = [
  { value: 'node.batteryLevel', label: 'Battery level (%)' }, { value: 'node.voltage', label: 'Voltage' },
  { value: 'node.hopsAway', label: 'Hops away' }, { value: 'node.role', label: 'Role (number)' },
  { value: 'node.ageMinutes', label: 'Node age (minutes since heard)' },
  { value: 'node.channelUtilization', label: 'Channel utilization' }, { value: 'node.airUtilTx', label: 'Air util TX' },
  { value: 'node.snr', label: 'Last SNR' },
  { value: 'node.latitude', label: 'Latitude' }, { value: 'node.longitude', label: 'Longitude' }, { value: 'node.altitude', label: 'Altitude' },
  { value: 'node.mobile', label: 'Mobile flag (1 = mobile, 0 = stationary)' },
];
const NODE_STRING: FieldOpt[] = [
  { value: 'node.longName', label: 'Long name' }, { value: 'node.shortName', label: 'Short name' },
  { value: 'node.nodeId', label: 'Node id' }, { value: 'node.roleName', label: 'Role name (e.g. ROUTER)' },
  // #4340 Phase 3 — see NODE_COMPLETENESS in engineContext.ts. Three states, so
  // "complete or not yet known" is expressible with the `is one of` operator.
  { value: 'node.completeness', label: 'Node info completeness (complete / incomplete / unknown)' },
];
// Latest telemetry of a metric for the subject node.
const TELEMETRY_FIELDS: FieldOpt[] = [
  { value: 'telemetry.batteryLevel', label: 'Battery level' }, { value: 'telemetry.voltage', label: 'Voltage' },
  { value: 'telemetry.temperature', label: 'Temperature' }, { value: 'telemetry.relativeHumidity', label: 'Humidity' },
  { value: 'telemetry.barometricPressure', label: 'Pressure' }, { value: 'telemetry.channelUtilization', label: 'Channel utilization' },
  { value: 'telemetry.airUtilTx', label: 'Air util TX' }, { value: 'telemetry.current', label: 'Current' }, { value: 'telemetry.iaq', label: 'IAQ (air quality)' },
  { value: 'telemetry.noiseFloor', label: 'Noise floor (local node only)' },
];

export function numericFields(triggerType: string): FieldGroup[] {
  const groups: FieldGroup[] = [];
  if (EVENT_NUMERIC[triggerType]?.length) groups.push({ label: 'This event', options: EVENT_NUMERIC[triggerType] });
  if (hasSubjectNode(triggerType)) {
    groups.push({ label: 'Node', options: NODE_NUMERIC });
    groups.push({ label: 'Latest telemetry', options: TELEMETRY_FIELDS });
  }
  return groups;
}
export function stringFields(triggerType: string): FieldGroup[] {
  const groups: FieldGroup[] = [];
  if (EVENT_STRING[triggerType]?.length) groups.push({ label: 'This event', options: EVENT_STRING[triggerType] });
  if (hasSubjectNode(triggerType)) groups.push({ label: 'Node', options: NODE_STRING });
  return groups;
}
/** Grouped field options for a numeric/string condition under the given trigger. */
export function fieldsFor(blockType: string, triggerType: string): FieldGroup[] {
  return blockType === 'condition.string' ? stringFields(triggerType) : numericFields(triggerType);
}

const NUMERIC_OP_OPTIONS = [
  { value: '==', label: '= equals' }, { value: '!=', label: '≠ not equals' },
  { value: '>', label: '> greater than' }, { value: '<', label: '< less than' },
  { value: '>=', label: '≥ at least' }, { value: '<=', label: '≤ at most' },
];
// Exported (one word) so autoAckParity.test.ts (#4340 Phase 3, WP5) can
// cross-check these labels/values against conditionEvaluator.ts's stringCompare.
export const STRING_OP_OPTIONS = [
  { value: 'contains', label: 'contains' }, { value: 'eq', label: 'equals' },
  { value: 'startsWith', label: 'starts with' }, { value: 'endsWith', label: 'ends with' },
  { value: 'regex', label: 'matches regex' }, { value: 'notRegex', label: "doesn't match regex" },
  { value: 'notContains', label: "doesn't contain" },
  // #4340 Phase 3: membership in a comma/whitespace-separated list, mirroring
  // Auto-Acknowledge's own autoAckIgnoredNodes parser (meshtasticManager.ts,
  // separators + case-insensitivity) — see conditionEvaluator.ts's `in`/`notIn`.
  { value: 'in', label: 'is one of (comma list)' },
  { value: 'notIn', label: "isn't one of (comma list)" },
];

// ─── Conditions (IF) ─────────────────────────────────────────────────────────

export const CONDITIONS: BlockDef[] = [
  {
    type: 'condition.always',
    label: 'Always (no filtering)',
    description: 'A pass-through that always matches — use it to run the actions on every trigger, with no filtering.',
    fields: [],
  },
  {
    type: 'condition.numeric',
    label: 'Number comparison',
    description: 'Compare a number — event field, node field, or latest telemetry.',
    fields: [
      { name: 'field', label: 'Field', kind: 'fieldselect' },
      { name: 'op', label: 'Operator', kind: 'select', options: NUMERIC_OP_OPTIONS },
      { name: 'value', label: 'Value', kind: 'text', tokens: true, placeholder: 'e.g. 20 or {{ var.threshold }}', help: 'A number, or {{ var.name }} to compare against a variable.' },
    ],
  },
  {
    type: 'condition.string',
    label: 'Text comparison',
    // NOTE: a condition block's `description` is not rendered — only the
    // trigger's is (AutomationBuilder.tsx). Guidance for these operators has to
    // live in a field's `help`, which is why the casing note sits on `op` below.
    description: 'Compare text — message text, node name, role name…',
    fields: [
      { name: 'field', label: 'Field', kind: 'fieldselect' },
      {
        name: 'op', label: 'Operator', kind: 'select', options: STRING_OP_OPTIONS,
        // Casing is NOT uniform across these operators, and nothing said so
        // until a user hit it (#4507): stringCompare() lower-cases both sides
        // for every operator except `eq`, `neq` and `regex`. Only `eq` and
        // `regex` are named below because `neq` is deliberately absent from
        // STRING_OP_OPTIONS — naming an operator the dropdown doesn't offer
        // would be worse than saying nothing. See stringCompare() in
        // server/services/automation/conditionEvaluator.ts.
        help: '“Equals”, “matches regex” and “doesn\'t match regex” are case-sensitive. The other operators ignore case.',
      },
      // Two `value` variants sharing one param name: same stored key, so the
      // typed value survives switching operators, while the regex case gets its
      // own placeholder and help. They MUST stay mutually exclusive — both
      // visible would render a duplicate input on a duplicate React key.
      {
        name: 'value', label: 'Value', kind: 'text', tokens: true, placeholder: 'e.g. ROUTER',
        showIf: { field: 'op', noneOf: ['regex', 'notRegex'] },
      },
      // `(?i)` works because the evaluator compiles with RE2
      // (src/utils/safeRegex.ts) — plain JS RegExp rejects inline flags.
      {
        name: 'value', label: 'Value', kind: 'text', tokens: true,
        placeholder: 'e.g. (?i)^(test|ping)',
        help: 'Case-sensitive. Prefix with (?i) to ignore case — e.g. (?i)^(test|ping). For “doesn\'t match regex”, a pattern that fails to compile blocks every message.',
        showIf: { field: 'op', oneOf: ['regex', 'notRegex'] },
      },
    ],
  },
  {
    type: 'condition.meshcoreScope',
    label: 'MeshCore message scope',
    description: 'Match a MeshCore message by its region scope — a specific region, unscoped (no region), or any scoped message. Meshtastic messages never match. Handy for nudging users who post unscoped or on a very broad region.',
    fields: [
      {
        name: 'mode', label: 'Match', kind: 'select',
        options: [
          { value: 'named', label: 'A specific region…' },
          { value: 'unscoped', label: 'Unscoped (no region)' },
          { value: 'scoped', label: 'Any scoped message' },
        ],
      },
      {
        name: 'regions', label: 'Region(s)', kind: 'regionSelect',
        placeholder: 'e.g. de, eu',
        help: 'Comma-separated region names to match (used when Match = a specific region). Case-insensitive.',
      },
      {
        name: 'includeUnscoped', label: 'Also match unscoped', kind: 'checkbox',
        help: 'When matching specific region(s), ALSO match messages sent with no region — e.g. “region de OR unscoped”.',
      },
    ],
  },
  {
    type: 'condition.sourceFilter',
    label: 'Source is one of…',
    description: 'Only continue for the selected source connection(s).',
    fields: [
      { name: 'sourceIds', label: 'Sources', kind: 'sourceMulti', help: 'Leave none selected to allow any source.' },
    ],
  },
  {
    type: 'condition.distance',
    label: 'Distance from a point',
    description: "Compare the node's distance from a location.",
    fields: [
      { name: 'op', label: 'Operator', kind: 'select', options: [{ value: '<', label: 'within (<)' }, { value: '>', label: 'farther than (>)' }] },
      { name: 'km', label: 'Distance (km)', kind: 'number', placeholder: '5' },
      { name: 'lat', label: 'Reference latitude', kind: 'number' },
      { name: 'lon', label: 'Reference longitude', kind: 'number' },
    ],
  },
  {
    type: 'condition.variable',
    label: 'Variable check',
    description: 'Check a user variable / flag.',
    fields: [
      { name: 'variable', label: 'Variable', kind: 'variable' },
      { name: 'op', label: 'Operator', kind: 'select', help: 'Leave blank to test "is set / true".', options: [{ value: '', label: 'is set / true' }, ...NUMERIC_OP_OPTIONS] },
      { name: 'value', label: 'Value', kind: 'text', tokens: true, placeholder: 'optional' },
    ],
  },
  {
    type: 'condition.timeRange',
    label: 'Time of day',
    description: 'Only within a time window.',
    fields: [
      { name: 'start', label: 'From (HH:MM)', kind: 'text', placeholder: '08:00' },
      { name: 'end', label: 'To (HH:MM)', kind: 'text', placeholder: '20:00' },
    ],
  },
];

const MOVEMENT_MESSAGE_HINTS: Record<string, string> = {
  'trigger.leftHome': 'A quiet little node {{ node.longName }} has left the Shire and gone off on an unexpected adventure.',
  'trigger.becameMobile': 'A wild stationary node {{ node.longName }} just uprooted itself and headed towards Isengard!',
  'trigger.becameLikelyAircraft': '{{ node.longName }} is {{ trigger.heightAboveGround }} m above the ground, probably flying.',
};

// ─── Actions (THEN) ──────────────────────────────────────────────────────────

export const ACTIONS: BlockDef[] = [
  {
    type: 'action.tapback',
    label: 'Send a tapback (reaction)',
    description: 'React to the triggering message.',
    // #4340: protocol/content emoji (the glyphs actually sent over the mesh), not UI
    // iconography — UiIcon does not apply. Glyphs are interpolated from the shared
    // table so they cannot drift.
    fields: [
      {
        // 'fixed' | 'hopCount' — see TapbackEmojiMode in src/types/automation.ts.
        name: 'emojiMode', label: 'Emoji source', kind: 'select',
        options: [
          { value: 'fixed', label: 'A fixed emoji' },
          { value: 'hopCount', label: `The message's hop count (${HOP_COUNT_EMOJIS[0]} direct, ${HOP_COUNT_EMOJIS[1]}–${HOP_COUNT_EMOJIS[HOP_EMOJI_MAX]})` },
        ],
        help: `Hop count reacts with ${HOP_COUNT_EMOJIS[0]} for a direct (0-hop) message and ${HOP_COUNT_EMOJIS[1]}–${HOP_COUNT_EMOJIS[HOP_EMOJI_MAX]} above, clamping at ${HOP_COUNT_EMOJIS[HOP_EMOJI_MAX]} — the same table Auto-Acknowledge uses. A message that came in through an MQTT source (bridge or broker) reacts with ${MQTT_SOURCE_EMOJI} instead, whatever its hop count, because it never crossed this radio's RF link. Triggers with no hop information (Schedule, System) record a skipped no-op.`,
      },
      { name: 'emoji', label: 'Emoji', kind: 'emoji', placeholder: '👍', showIf: { field: 'emojiMode', notEquals: 'hopCount' } },
      { name: 'sourceIds', label: 'Send via sources', kind: 'sendSourceMulti', help: 'Which radios send the reaction (a MeshCore source reacts only to a MeshCore message it received itself; hop limit does not apply there). Leave none to use the source that triggered the automation — but a source IS required for source-less triggers like System events and Schedules.' },
      HOP_LIMIT_FIELD,
    ],
  },
  {
    type: 'action.sendMessage',
    label: 'Send a message',
    description: 'Send text to a channel or as a DM.',
    fields: [
      {
        name: 'text', label: 'Message', kind: 'textarea', tokens: true,
        placeholder: 'Hello {{ trigger.senderLabel }}!',
        placeholderByTrigger: MOVEMENT_MESSAGE_HINTS,
        suggestTemplate: true,
        help: 'Use {{ trigger.field }}, {{ node.longName }}, or {{ var.name }} to insert values. On Became mobile / Left home, prefer {{ node.longName }} (or {{ node.nodeId }}) — those triggers have no senderLabel.',
      },
      { name: 'sourceIds', label: 'Send via sources', kind: 'sendSourceMulti', help: 'Which radios to send through (MQTT sources are receive-only and excluded). Leave none to use the source that triggered the automation — but a source IS required for source-less triggers like System events and Schedules.' },
      { name: 'channels', label: 'On channels', kind: 'channelMulti', help: 'Channels to post to, unified by name + key across your sources (the correct local slot is resolved per source). Leave none to use the triggering channel.' },
      { name: 'to', label: 'DM to node #', kind: 'text', tokens: true, placeholder: 'blank = channel; {{ trigger.from }} replies to sender', advanced: true },
      { name: 'replyToTrigger', label: 'Reply to the triggering message', kind: 'checkbox', advanced: true, help: 'Meshtastic: threads the reply as a tapback. MeshCore sends no threaded reply, so instead it auto-prepends the @[sender]: mention (using {{ trigger.senderLabel }} — sender name, else channel name, else id) to your text, so you don’t have to write it yourself. An existing @[…] mention in your text = no change.' },
      {
        name: 'maxAttempts', label: 'DM resend attempts', kind: 'number', advanced: true,
        placeholder: '1', // 1–3; mirrors SEND_MAX_ATTEMPTS_* in src/types/automation.ts.
        // Only meaningful for a DM — the queue hardcodes 1 attempt for channel
        // sends. Reuses Phase 2's showIf.truthy so an unset/blank/0 `to` hides it.
        showIf: { field: 'to', truthy: true },
        help: 'Resend this DM (1–3) until the recipient ACKs it — the same retry Auto-Acknowledge uses. Leave blank for a single send. Setting it routes the DM through the source’s outgoing queue, which also spaces sends 30 seconds apart. Meshtastic DMs only: ignored for channel messages and MeshCore, and ignored when Hop limit is 0.',
      },
      {
        name: 'splitLongMessages', label: 'Split long messages', kind: 'checkbox', advanced: true,
        help: `Meshtastic and MeshCore. A Meshtastic message holds ${MESHTASTIC_MAX_TEXT_BYTES} bytes. A MeshCore message holds ${MESHCORE_MAX_TEXT_BYTES} bytes in a DM, less on a channel (${MESHCORE_MAX_TEXT_BYTES} minus your node name and 2). A longer message is cut to fit unless you split it. Split messages go out as up to ${SPLIT_MAX_PARTS} messages, ${SPLIT_PART_GAP_MS / 1000} seconds apart, each marked like "(1/${SPLIT_MAX_PARTS})", and every repeater or router in range repeats each one. Each source and channel sends its own set, so airtime grows with both.`,
      },
      HOP_LIMIT_FIELD,
      {
        name: 'scopeMode', label: 'MeshCore scope', kind: 'select', advanced: true,
        options: [
          { value: 'inherit', label: 'Inherit (channel / source default)' },
          { value: 'trigger', label: "Match the triggering message's scope" },
          { value: 'unscoped', label: 'Unscoped (flood, no region)' },
          { value: 'named', label: 'A specific region…' },
        ],
        help: 'Region a MeshCore message floods to (controls propagation). MeshCore only — ignored by Meshtastic sources.',
      },
      {
        name: 'scopeName', label: 'Region', kind: 'regionSelect', advanced: true, tokens: true,
        placeholder: 'e.g. paris', help: 'Used when MeshCore scope is "A specific region".',
      },
      {
        name: 'senderName', label: 'Send as', kind: 'senderNameSelect', advanced: true,
        placeholder: 'Node name',
        help: 'MeshCore channel sends only; a source that does not allow this name sends under its own name.',
      },
    ],
  },
  {
    type: 'action.tracePathSchedule',
    label: 'Trace MeshCore paths on a schedule',
    description: 'Trace to one or more MeshCore contacts, each on its own interval, and keep the per-hop SNR.',
    fields: [
      {
        name: 'paths', label: 'Paths', kind: 'tracePaths',
        // Limits mirror src/types/tracePathSchedule.ts (enforced server-side).
        help: 'Each path runs on its own interval, at least every 10 minutes. This step only traces the paths that are due, so run the automation from a Schedule trigger that fires every minute (cron: * * * * *). Results appear under Trace SNR history in each contact\u2019s Node Details.',
        warning: 'Each trace is a packet relayed hop by hop (and back again with the return leg on). One source sends at most 12 scheduled traces an hour; paths past that wait for the next hour.',
      },
      { name: 'sourceIds', label: 'Via MeshCore sources', kind: 'sendSourceMulti', protocolFilter: 'meshcore', help: 'Which MeshCore companion sends the traces. A Schedule trigger has no source of its own, so pick one.' },
      { name: 'autoReturn', label: 'Trace the return leg too', kind: 'checkbox', help: 'Brings the trace back along the same route, so both directions of each hop are measured. Doubles the airtime of each trace.' },
    ],
  },
  {
    type: 'action.nodeManage',
    label: 'Manage the node',
    description: 'Favorite / ignore / delete the subject node.',
    fields: [
      {
        name: 'op', label: 'Operation', kind: 'select',
        options: [
          { value: 'favorite', label: 'Favorite' }, { value: 'unfavorite', label: 'Unfavorite' },
          { value: 'ignore', label: 'Ignore' }, { value: 'unignore', label: 'Unignore' },
          { value: 'delete', label: 'Delete' },
        ],
      },
    ],
  },
  {
    type: 'action.requestData',
    label: 'Request data from a node',
    description: 'Ask a node for telemetry, position, a traceroute, etc. (e.g. poll a remote sensor on a schedule).',
    fields: [
      {
        name: 'op', label: 'Request', kind: 'select',
        options: [
          { value: 'telemetry', label: 'Telemetry' },
          { value: 'position', label: 'Position (Meshtastic)' },
          { value: 'traceroute', label: 'Traceroute / path' },
          { value: 'nodeinfo', label: 'Node info exchange (Meshtastic)' },
          { value: 'neighbors', label: 'Neighbor info' },
          { value: 'advert', label: 'Announce self (advert)' },
        ],
        help: 'Requests data from / about the target node. Ops a protocol can’t do are skipped.',
      },
      {
        name: 'telemetryType', label: 'Telemetry type', kind: 'select',
        options: [
          { value: 'device', label: 'Device' },
          { value: 'environment', label: 'Environment' },
          { value: 'airQuality', label: 'Air quality' },
          { value: 'power', label: 'Power' },
        ],
        help: 'Used when Request = Telemetry (Meshtastic). e.g. "Environment" for a remote weather sensor (#3835).',
      },
      {
        name: 'advertMode', label: 'Advert reach (MeshCore)', kind: 'select',
        // Values mirror MeshCoreAdvertMode in src/types/meshcoreAdvert.ts.
        // 'zero_hop' MUST be first: defaultParams() seeds it on new blocks.
        options: [
          { value: 'zero_hop', label: 'Zero-hop (nearby nodes only)' },
          { value: 'flood', label: 'Flood (whole mesh)' },
        ],
        // Actions saved before this field existed have always flooded.
        absentValue: 'flood',
        showIf: { field: 'op', equals: 'advert' },
        warningByValue: {
          flood: 'Flood adverts are repeated by every repeater within 8 hops: with 20 repeaters in reach about 9 s (US) / 25 s (EU) of channel time each. Automated flood adverts run at most once per hour per source; extra floods are skipped and the step fails.',
        },
        help: 'Zero-hop reaches nodes in direct radio range; flood crosses the whole mesh. Meshtastic ignores this.',
      },
      { name: 'sourceIds', label: 'Via sources', kind: 'sendSourceMulti', help: 'Which radio(s) to send the request through. Leave none to use the triggering source — but a source IS required for source-less triggers (Schedule / System).' },
      { name: 'to', label: 'Target node', kind: 'text', tokens: true, advanced: true, placeholder: 'blank = triggering node; {{ trigger.from }}', help: 'Node # (Meshtastic) or contact public key (MeshCore). Leave blank to target the triggering node. Not used for "Announce self".' },
      { name: 'channel', label: 'Channel #', kind: 'number', advanced: true, placeholder: 'blank = triggering channel', help: 'Meshtastic: which channel to send the request on — e.g. a private sensor channel. Ignored by MeshCore.' },
    ],
  },
  {
    type: 'action.broadcastWaypoint',
    label: 'Broadcast a waypoint',
    description: 'Create or update a Meshtastic waypoint and broadcast it (e.g. a border wait time from a script). Each run updates the same waypoint. A waypoint goes out at most once per 30 minutes; runs in between update it on the map without sending.',
    fields: [
      { name: 'sourceId', label: 'Send via source', kind: 'meshtasticSourceSelect', help: 'The Meshtastic radio that owns and broadcasts this waypoint.' },
      {
        name: 'waypointKey', label: 'Waypoint key', kind: 'text', tokens: true, varsOnly: true, placeholder: 'e.g. border-north',
        help: 'Names this waypoint within the automation, so each run updates it instead of creating a new one. Use a different key for each waypoint. Accepts {{ var.* }} only.',
      },
      { name: 'latitude', label: 'Latitude', kind: 'text', tokens: true, placeholder: '32.5423 or {{ var.wait.lat }}' },
      { name: 'longitude', label: 'Longitude', kind: 'text', tokens: true, placeholder: '-117.0291 or {{ var.wait.lon }}' },
      { name: 'name', label: 'Name', kind: 'text', tokens: true, placeholder: 'San Ysidro {{ var.wait.minutes }} min', help: 'Up to 29 bytes; longer names are cut short.' },
      { name: 'description', label: 'Description', kind: 'textarea', tokens: true, help: 'Up to 99 bytes; longer text is cut short.' },
      { name: 'icon', label: 'Icon', kind: 'emoji', placeholder: '📍' },
      { name: 'expireHours', label: 'Expires after (hours)', kind: 'text', tokens: true, placeholder: 'blank = never', help: 'Counted from each run. Up to 720 hours (30 days).' },
      { name: 'channel', label: 'Channel #', kind: 'number', placeholder: '0', help: 'Device channel slot (0–7) the waypoint is broadcast on.' },
      WAYPOINT_HOP_LIMIT_FIELD,
      {
        name: 'onlyWhenChanged', label: 'Only send when changed', kind: 'checkbox',
        help: 'Skip the send when the name, description, position, icon, expiry, channel and hop limit match what was last sent. Off: send on every run allowed by the 30-minute limit.',
      },
    ],
  },
  {
    type: 'action.deviceReboot',
    label: 'Reboot the node',
    description: 'Reboot the physical device — e.g. reinitialize a flaky BLE bridge or MQTT proxy on a daily schedule.',
    fields: [
      { name: 'sourceIds', label: 'Reboot which node(s)', kind: 'sendSourceMulti', help: 'The connected node(s) to reboot. Leave none to use the source that triggered the automation — but a source IS required for source-less triggers like Schedules and System events. (MQTT sources have no physical device and are excluded.)' },
      { name: 'targetNodeNum', label: 'Remote target node #', kind: 'nodeNum', advanced: true, placeholder: 'blank = locally-connected node; 1017730782 or !3ca956de', help: 'Meshtastic remote-admin reboot: leave blank to reboot the locally-connected node; set a node number to reboot a remote node over the mesh (uses the session-passkey admin mechanism — the target must have granted admin access). Setting the connected node’s own number is treated as a local reboot, not a remote one. Accepts a decimal node number or a hex id (!3ca956de). Ignored by MeshCore.' },
      { name: 'seconds', label: 'Reboot delay (seconds)', kind: 'number', advanced: true, placeholder: '10', help: 'Meshtastic: how long the device waits before rebooting (default 10s). Ignored by MeshCore.' },
    ],
  },
  {
    type: 'action.setAutomationEnabled',
    label: 'Enable or disable an automation',
    description: 'Turn another automation (or this one) on or off. Sends nothing on the mesh. If an automation disables itself, the rest of its actions are skipped.',
    fields: [
      {
        name: 'automationId', label: 'Automation', kind: 'automationSelect',
        help: 'Pick an automation, or choose "Enter an id or template" to type an id such as {{ var.targetAutomation }}. An id that matches no automation fails the step. Avoid building the id from message text: anyone who can message this node could then switch your automations.',
      },
      {
        name: 'mode', label: 'Change', kind: 'select',
        // Values mirror AutomationEnableMode in src/types/automation.ts.
        // 'set' MUST be first: defaultParams() seeds it on new blocks.
        options: [
          { value: 'set', label: 'Set to' },
          { value: 'toggle', label: 'Toggle (flip its current state)' },
        ],
        absentValue: 'set',
      },
      {
        name: 'enabled', label: 'New state', kind: 'select',
        // Stored as the strings 'true'/'false'; the engine coerces them. JSON
        // mode also accepts a boolean or a {{ }} template.
        options: [
          { value: 'false', label: 'Disabled' },
          { value: 'true', label: 'Enabled' },
        ],
        showIf: { field: 'mode', notEquals: 'toggle' },
      },
    ],
  },
  {
    type: 'action.setSourceForwardingEnabled',
    label: 'Turn forwarding on or off',
    description: 'Switch Message Forwarding on or off for one source, e.g. quiet it overnight. Off stops every forwarding rule on that source; on lets each rule follow its own checkbox again. Sends nothing on the mesh. You need Automation write permission on the source to save this.',
    fields: [
      {
        name: 'sourceId', label: 'Source', kind: 'forwardingSourceSelect',
        help: 'The Meshtastic or MeshCore source whose forwarding to switch. Must be picked here, not built from a template.',
      },
      {
        name: 'mode', label: 'Change', kind: 'select',
        // Values mirror AutomationEnableMode in src/types/automation.ts.
        // 'set' MUST be first: defaultParams() seeds it on new blocks.
        options: [
          { value: 'set', label: 'Set to' },
          { value: 'toggle', label: 'Toggle (flip its current state)' },
        ],
        absentValue: 'set',
      },
      {
        name: 'enabled', label: 'New state', kind: 'select',
        // Stored as the strings 'true'/'false'; the engine coerces them.
        options: [
          { value: 'false', label: 'Off' },
          { value: 'true', label: 'On' },
        ],
        showIf: { field: 'mode', notEquals: 'toggle' },
      },
    ],
  },
  {
    type: 'action.notify',
    label: 'Send a notification',
    description: 'Send an external notification (Apprise).',
    fields: [
      { name: 'title', label: 'Title', kind: 'text', tokens: true, placeholder: 'MeshMonitor alert', suggestTemplate: true },
      {
        name: 'body', label: 'Body', kind: 'textarea', tokens: true,
        placeholder: 'Node {{ trigger.fromId }} said {{ trigger.text }}',
        placeholderByTrigger: MOVEMENT_MESSAGE_HINTS,
        suggestTemplate: true,
      },
      {
        name: 'type', label: 'Severity', kind: 'select', advanced: true,
        options: [
          { value: 'info', label: 'Info' }, { value: 'success', label: 'Success' },
          { value: 'warning', label: 'Warning' }, { value: 'failure', label: 'Failure' },
        ],
        help: 'Apprise notification type (affects colour/icon on supported services).',
      },
      {
        name: 'urls', label: 'Apprise URL(s)', kind: 'textarea', advanced: true,
        placeholder: 'discord://… or tgram://… (one per line)',
        help: 'Optional. One Apprise service URL per line. Leave blank to use the Apprise API server’s configured targets.',
      },
    ],
  },
  {
    type: 'flow.setVar',
    label: 'Set a variable / flag',
    description: 'Write a user variable.',
    fields: [
      { name: 'variable', label: 'Variable', kind: 'variable' },
      {
        name: 'op', label: 'Action', kind: 'select',
        options: [
          { value: 'set', label: 'Set to value' }, { value: 'increment', label: 'Increment by' },
          { value: 'flag', label: 'Raise flag' }, { value: 'clear', label: 'Clear / lower flag' },
        ],
      },
      { name: 'value', label: 'Value', kind: 'text', tokens: true, placeholder: 'for Set / Increment' },
    ],
  },
  {
    type: 'action.nothing',
    label: 'Do nothing',
    description: 'A no-op. Use it when a rule should only contribute its IF result to a FINALLY (ANY/ALL/NONE) step without doing anything on its own.',
    fields: [],
  },
  {
    type: 'action.runScript',
    label: 'Run a script',
    description: 'Run a script from the server’s scripts folder. The trigger context is passed as MM_* environment variables; the script’s output can be stored in a variable, or kept for this run only and read by later steps.',
    fields: [
      { name: 'scriptPath', label: 'Script', kind: 'scriptselect', help: 'A script file in the server’s scripts directory ($DATA_DIR/scripts).' },
      { name: 'args', label: 'Arguments', kind: 'text', tokens: true, advanced: true,
        placeholder: 'e.g. --from {{ trigger.from }} --text "{{ trigger.text }}"',
        help: 'Optional CLI arguments. Supports {{ var.x }} and {{ trigger.field }} templates. Shell-style quoting is honored, so "hello world" stays one arg.' },
      // `resultTarget` edits TWO params: `resultVariable` (a saved variable) or
      // `outputName` (#5636, kept for this run only). The field is named for the
      // first; AutomationBuilder writes whichever the user picks.
      { name: 'resultVariable', label: 'Store result in', kind: 'resultTarget', advanced: true, help: 'Optional. A variable keeps the script’s output after the run — use a "json" variable and index it later as {{ var.name.field }}. “This run only” keeps it just until this run ends, with no variable to define.' },
      { name: 'timeoutSeconds', label: 'Timeout (seconds)', kind: 'number', advanced: true, placeholder: '30' },
    ],
  },
  {
    type: 'action.aiSummarize',
    label: 'Summarize channels (AI)',
    description: 'Summarize recent messages from one or more channels with the AI endpoint set in Global Settings → AI channel summaries. Sends nothing over the mesh. Add a Notify step after it with {{ steps.summary.output }} in the body to send the summary. When the channels are too quiet, the run stops here so no empty summary goes out. The messages, with sender names, go to that endpoint.',
    fields: [
      { name: 'sourceIds', label: 'Sources', kind: 'sourceMulti', help: 'Which sources to read the channels from.' },
      { name: 'channels', label: 'Channels', kind: 'channelMulti', help: 'Channels to summarize, matched by name on each source.' },
      { name: 'outputName', label: 'Name the summary', kind: 'text', initial: 'summary', help: 'Later steps read the summary as {{ steps.NAME.output }}. Lower-case letters, digits and _, starting with a letter.' },
      {
        name: 'window', label: 'Messages from', kind: 'select',
        options: [
          { value: 'hours', label: 'The last N hours' },
          { value: 'sinceLastRun', label: 'Since this automation last ran' },
        ],
        help: '"Since last run" starts at the last completed run, so a failed run’s messages are picked up next time. The first run uses the hours below.',
      },
      { name: 'lookbackHours', label: 'Hours', kind: 'number', placeholder: '24' },
      { name: 'excludeAutomated', label: 'Leave out automated messages', kind: 'checkbox', initial: true, help: 'Drops Meshtastic messages flagged as automated (auto-replies, bots, MeshMonitor’s own automations). MeshCore messages carry no such flag.' },
      { name: 'minMessages', label: 'Skip when fewer than', kind: 'number', placeholder: '1', help: 'With fewer messages than this, nothing is summarized and the run stops.' },
      { name: 'prompt', label: 'Extra instructions', kind: 'textarea', tokens: true, advanced: true, placeholder: 'e.g. Use bullet points. Highlight anything about the repeater.', help: 'Added to the built-in prompt.' },
      { name: 'maxLength', label: 'Summary length (characters)', kind: 'number', advanced: true, help: 'Asks the model to stay under this many characters. Not a hard cut.' },
      { name: 'maxInputChars', label: 'Transcript limit (characters)', kind: 'number', advanced: true, placeholder: '100000', help: 'The oldest messages are left out past this size, to fit the model’s context.' },
    ],
  },
  {
    type: 'action.delay',
    label: 'Pause',
    description: 'Wait a number of seconds before the next action runs. Use it to space out a sequence — e.g. let a repeater finish transmitting before you reply. Pauses only this run (max 300s); it is not durable across a restart.',
    fields: [
      { name: 'seconds', label: 'Seconds', kind: 'number', placeholder: '5', help: 'How long to wait before the next action (0–300).' },
    ],
  },
];

export const BLOCK_BY_TYPE: Record<string, BlockDef> = Object.fromEntries(
  [...TRIGGERS, ...CONDITIONS, ...ACTIONS].map((b) => [b.type, b]),
);
