/**
 * Meshtastic channel ↔ LXMF forward templates (#6776).
 *
 * `mtLxmfForwardTemplate` (one-way) installs ONE rule: a Meshtastic channel post
 * is sent as an LXMF direct message, through a Reticulum source, to each listed
 * LXMF destination hash (one `action.sendMessage` per hash). It sends nothing
 * over LoRa.
 *
 * `mtLxmfTwoWayTemplate` installs that rule plus its mirror: an LXMF message from
 * an ALLOWLISTED hash is posted on the Meshtastic channel. There is no "any
 * sender" option. Each hash gets its own rule branch (rules fan out from the
 * trigger, see `../compile.ts`) whose `fromId equals <hash>` condition is the
 * allowlist; a hash not listed matches no branch and nothing is sent.
 *
 * Loop safety mirrors the Meshtastic ↔ Reticulum DM relay recipe: every
 * forwarded body starts with `[fwd]`, and both directions refuse text that
 * contains it. The LXMF → channel rule also keeps the engine's #3914
 * self-origin guard and a tight rate limit (5 posts per 600 s by default),
 * since each post costs LoRa airtime. Both install disabled (the import route
 * always lands automations disabled).
 *
 * build() is lenient (any text yields a valid graph, which the catalog
 * integrity matrix relies on); validate() rejects malformed hashes and node ids
 * before install.
 */
import { compile, type WorkflowForm, type FormBlock } from '../compile';
import type { AutomationTemplate, BuiltAutomation, ParamSpec } from './types';
import { asSourceIds, asChannelSelection, normalizeRateLimitMax } from './helpers';

/** Loop-guard tag: every forwarded body starts with it, and no rule forwards text holding it. */
export const LXMF_FORWARD_TAG = '[fwd]';

export const OUTBOUND_RATE_LIMIT_DEFAULT = 5;
export const OUTBOUND_RATE_LIMIT_WINDOW_SECONDS = 60;
export const INBOUND_RATE_LIMIT_DEFAULT = 5;
export const INBOUND_RATE_LIMIT_WINDOW_SECONDS = 600;

const FORWARD_BODY = `${LXMF_FORWARD_TAG} {{ trigger.fromName }}: {{ trigger.text }}`;

const LXMF_HASH_RE = /^[0-9a-f]{32}$/;
const NODE_ID_RE = /^![0-9a-f]{8}$/;

/** Split a free-form list (newlines, commas, spaces) into lowercase, de-duplicated tokens. */
export function parseLxmfHashes(v: unknown): string[] {
  if (typeof v !== 'string') return [];
  const out: string[] = [];
  for (const raw of v.split(/[\s,;]+/)) {
    const h = raw.trim().replace(/^<|>$/g, '').toLowerCase();
    if (h && !out.includes(h)) out.push(h);
  }
  return out;
}

/** `!A1B2C3D4` / `a1b2c3d4` → `!a1b2c3d4` (MeshMonitor stores node ids lowercase). Blank → undefined. */
export function normalizeNodeId(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  const t = v.trim().toLowerCase();
  if (!t) return undefined;
  return /^[0-9a-f]{8}$/.test(t) ? `!${t}` : t;
}

function validate(values: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const bad = parseLxmfHashes(values.lxmfHashes).filter((h) => !LXMF_HASH_RE.test(h));
  if (bad.length > 0) {
    errors.push(`Not an LXMF address (32 hex characters): ${bad.join(', ')}`);
  }
  const node = normalizeNodeId(values.senderNode);
  if (node && !NODE_ID_RE.test(node)) {
    errors.push(`Not a Meshtastic node id (like !a1b2c3d4): ${String(values.senderNode).trim()}`);
  }
  return errors;
}

const ENCRYPTED_WARNING =
  'This channel uses its own key. Forwarded text leaves the Meshtastic channel encryption: '
  + 'LXMF encrypts it in transit, but it is stored on the LXMF recipient\'s side (and in MeshMonitor).';

const INBOUND_WARNING =
  'Each allowed LXMF message becomes one Meshtastic channel packet, re-sent by every hop. '
  + 'LoRa airtime is shared by the whole mesh: keep this low.';

const MT_SOURCE: ParamSpec = {
  name: 'mtSource', label: 'Meshtastic source', kind: 'sourceMulti', protocolFilter: 'meshtastic',
  help: 'The Meshtastic connection that hears the channel. Only the first one picked is used.',
};
const RET_SOURCE: ParamSpec = {
  name: 'retSource', label: 'Reticulum source', kind: 'sendSourceMulti', protocolFilter: 'reticulum',
  help: 'The Reticulum connection that sends (and receives) the LXMF messages. Only the first one picked is used. Press Announce now on it before you enable the rule.',
};
const OUTBOUND_RATE: ParamSpec = {
  name: 'rateLimitMax', label: 'Max forwards to LXMF per minute', kind: 'number', advanced: true,
  placeholder: String(OUTBOUND_RATE_LIMIT_DEFAULT),
  help: `Flood guard for the Meshtastic → LXMF rule: at most this many forwards per ${OUTBOUND_RATE_LIMIT_WINDOW_SECONDS} seconds, across all destinations. Blank = ${OUTBOUND_RATE_LIMIT_DEFAULT}.`,
};

interface OutboundSpec {
  mtSource?: string;
  mtChannels: Array<{ name: string; protocol?: string }>;
  senderNode?: string;
  retSource?: string;
  hashes: string[];
  rateLimitMax?: number;
}

/** WHEN a channel post arrives on the Meshtastic side THEN DM it to every LXMF hash. */
export function buildOutboundForm(spec: OutboundSpec): WorkflowForm {
  const triggerParams: Record<string, unknown> = {
    rateLimit: {
      maxActions: spec.rateLimitMax ?? OUTBOUND_RATE_LIMIT_DEFAULT,
      windowSeconds: OUTBOUND_RATE_LIMIT_WINDOW_SECONDS,
    },
    // Opt out of the #3914 self-origin guard, like bridge.ts: a script or person
    // posting through the connected node itself must still be forwarded. Safe:
    // this rule sends no LoRa packet, and our own LXMF → channel posts carry
    // `[fwd]`, which the guard below refuses.
    includeSelf: true,
  };
  if (spec.mtChannels.length > 0) triggerParams.channels = spec.mtChannels;

  const conditions: FormBlock[] = [];
  if (spec.mtSource) conditions.push({ type: 'condition.sourceFilter', params: { sourceIds: [spec.mtSource] } });
  // Channel posts only; LXMF messages are always DMs, so this also keeps the
  // Reticulum side out of this rule.
  conditions.push({ type: 'condition.numeric', params: { field: 'isDM', op: '==', value: '0' } });
  if (spec.senderNode) {
    conditions.push({ type: 'condition.string', params: { field: 'fromId', op: 'eq', value: spec.senderNode } });
  }
  conditions.push({ type: 'condition.string', params: { field: 'text', op: 'notContains', value: LXMF_FORWARD_TAG } });

  const actions: FormBlock[] = spec.hashes.map((hash) => ({
    type: 'action.sendMessage',
    params: {
      text: FORWARD_BODY,
      ...(spec.retSource ? { sourceIds: [spec.retSource] } : {}),
      to: hash,
    },
  }));

  return {
    trigger: { type: 'trigger.message', params: triggerParams },
    rules: [{ conditions, actions }],
    combine: null,
  };
}

interface InboundSpec {
  mtSource?: string;
  mtChannel?: { name: string; protocol?: string };
  retSource?: string;
  hashes: string[];
  rateLimitMax?: number;
}

/**
 * WHEN an LXMF message arrives THEN post it on the Meshtastic channel, but only
 * from an allowlisted hash: one rule branch per hash, each gated by
 * `fromId equals <hash>`. The self-origin guard stays on (no `includeSelf`).
 */
export function buildInboundForm(spec: InboundSpec): WorkflowForm {
  const sendParams: Record<string, unknown> = { text: FORWARD_BODY };
  if (spec.mtSource) sendParams.sourceIds = [spec.mtSource];
  if (spec.mtChannel) sendParams.channels = [spec.mtChannel];

  const rules = spec.hashes.map((hash) => {
    const conditions: FormBlock[] = [];
    if (spec.retSource) conditions.push({ type: 'condition.sourceFilter', params: { sourceIds: [spec.retSource] } });
    conditions.push({ type: 'condition.string', params: { field: 'fromId', op: 'eq', value: hash } });
    conditions.push({ type: 'condition.string', params: { field: 'text', op: 'notContains', value: LXMF_FORWARD_TAG } });
    return { conditions, actions: [{ type: 'action.sendMessage', params: { ...sendParams } }] };
  });

  return {
    trigger: {
      type: 'trigger.message',
      params: {
        rateLimit: {
          maxActions: spec.rateLimitMax ?? INBOUND_RATE_LIMIT_DEFAULT,
          windowSeconds: INBOUND_RATE_LIMIT_WINDOW_SECONDS,
        },
      },
    },
    rules,
    combine: null,
  };
}

function buildOneWay(values: Record<string, unknown>): BuiltAutomation {
  return {
    name: 'MT_to_LXMF_Forward',
    description: `Sends Meshtastic channel posts to LXMF destinations through a Reticulum source, tagged "${LXMF_FORWARD_TAG}". Installs disabled: review it, press Announce now on the Reticulum source, then enable.`,
    config: compile(buildOutboundForm({
      mtSource: asSourceIds(values.mtSource)[0],
      mtChannels: asChannelSelection(values.mtChannel),
      senderNode: normalizeNodeId(values.senderNode),
      retSource: asSourceIds(values.retSource)[0],
      hashes: parseLxmfHashes(values.lxmfHashes),
      rateLimitMax: normalizeRateLimitMax(values.rateLimitMax),
    })),
  };
}

function buildTwoWay(values: Record<string, unknown>): BuiltAutomation[] {
  const mtSource = asSourceIds(values.mtSource)[0];
  const mtChannel = asChannelSelection(values.mtChannel)[0];
  const retSource = asSourceIds(values.retSource)[0];
  const hashes = parseLxmfHashes(values.lxmfHashes);
  return [
    {
      name: 'MT_to_LXMF_Forward',
      description: `Sends Meshtastic channel posts to the allowlisted LXMF destinations, tagged "${LXMF_FORWARD_TAG}". Installs disabled.`,
      config: compile(buildOutboundForm({
        mtSource,
        mtChannels: mtChannel ? [mtChannel] : [],
        retSource,
        hashes,
        rateLimitMax: normalizeRateLimitMax(values.rateLimitMax),
      })),
    },
    {
      name: 'LXMF_to_MT_Channel',
      description: `Posts LXMF messages from the allowlisted addresses only on the Meshtastic channel, tagged "${LXMF_FORWARD_TAG}". Every post costs LoRa airtime. Installs disabled.`,
      config: compile(buildInboundForm({
        mtSource,
        mtChannel,
        retSource,
        hashes,
        rateLimitMax: normalizeRateLimitMax(values.inboundRateLimitMax),
      })),
    },
  ];
}

export const mtLxmfForwardTemplate: AutomationTemplate = {
  id: 'mt-lxmf-forward',
  name: 'MT → LXMF Forward',
  description: 'Send the posts of a Meshtastic channel to one or more LXMF (Reticulum) addresses, for example to read a sensor channel in Sideband. One way only, no LoRa airtime. Installs disabled.',
  icon: 'forward',
  tags: ['Bridge', 'Reticulum', 'Relay'],
  params: [
    MT_SOURCE,
    {
      name: 'mtChannel', label: 'Meshtastic channels', kind: 'channelMulti', protocolFilter: 'meshtastic',
      warningWhenEncrypted: ENCRYPTED_WARNING,
      help: 'The channel(s) to forward. It must be a channel your node has.',
    },
    {
      name: 'senderNode', label: 'Only from node (optional)', kind: 'text', placeholder: '!a1b2c3d4',
      help: 'Forward only this node\'s posts. Blank = every sender on the channel.',
    },
    RET_SOURCE,
    {
      name: 'lxmfHashes', label: 'LXMF addresses', kind: 'textarea',
      placeholder: '32 hex characters each, one per line',
      help: 'The LXMF destination hashes to send to. Each one gets its own message.',
    },
    OUTBOUND_RATE,
  ],
  required: ['mtSource', 'mtChannel', 'retSource', 'lxmfHashes'],
  validate,
  build: buildOneWay,
};

export const mtLxmfTwoWayTemplate: AutomationTemplate = {
  id: 'mt-lxmf-two-way',
  name: 'MT ↔ LXMF Channel',
  description: 'Talk through a Meshtastic channel with people who only have an LXMF (Reticulum) app. Channel posts go to the listed addresses, and only those addresses can post back. Installs a pair of automations, disabled.',
  icon: 'bidirectional',
  tags: ['Bridge', 'Reticulum', 'Relay'],
  multi: true,
  params: [
    MT_SOURCE,
    {
      name: 'mtChannel', label: 'Meshtastic channel', kind: 'channelMulti', protocolFilter: 'meshtastic',
      warningWhenEncrypted: ENCRYPTED_WARNING,
      help: 'Pick one channel. Use a quiet channel, never a busy community or primary channel. Only the first one picked is used.',
    },
    RET_SOURCE,
    {
      name: 'lxmfHashes', label: 'Allowed LXMF addresses', kind: 'textarea',
      placeholder: '32 hex characters each, one per line',
      help: 'The allowlist. Channel posts go to each of these, and only messages from these addresses are posted on the channel. Messages from any other address are ignored.',
    },
    {
      name: 'inboundRateLimitMax', label: 'Max channel posts from LXMF per 10 minutes', kind: 'number',
      placeholder: String(INBOUND_RATE_LIMIT_DEFAULT),
      warning: INBOUND_WARNING,
      help: `Caps the LXMF → channel rule at this many posts per ${INBOUND_RATE_LIMIT_WINDOW_SECONDS / 60} minutes, across all senders. Blank = ${INBOUND_RATE_LIMIT_DEFAULT}. Long messages are cut to about 200 bytes.`,
    },
    OUTBOUND_RATE,
  ],
  required: ['mtSource', 'mtChannel', 'retSource', 'lxmfHashes'],
  validate,
  build: buildTwoWay,
};
