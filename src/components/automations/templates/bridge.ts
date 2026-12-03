/**
 * MT↔MC Bridge template (Automation Template Gallery, Phase 4).
 *
 * Installs a MATCHED PAIR of automations that relay channel text between a
 * Meshtastic source/channel and a MeshCore source/channel: one rule watches
 * the Meshtastic side and forwards to MeshCore, the other watches the
 * MeshCore side and forwards to Meshtastic. Both directions prefix the
 * relayed text with a protocol tag ("MT@name: " / "MC@name: ") so a human
 * reading either channel can tell where a message originated.
 *
 * LOOP SAFETY is the whole point of this file. Without a guard, a message
 * relayed MT→MC would come straight back through the MC→MT rule (same text,
 * same channel pairing) and bounce forever. Both directions therefore carry
 * the SAME two `condition.string notRegex` guards: the MT→MC rule refuses to
 * forward anything carrying "MT@" (its own tag — an echo/loop) OR "MC@" (a
 * message that just came FROM the MC→MT rule and would otherwise bounce
 * straight back). The one exception is a tag right after "[" — a MeshCore
 * mention such as `@[MT@alice]`, which a relay never starts with (#6667). See
 * `bridge.loopSafety.test.ts` for the round-trip proof.
 *
 * With "Split long messages" on, the shared splitter repeats the leading tag on
 * every part (`planAutomatedTextParts`, #6666), so parts 2..N hit the same
 * guard. That lives in the splitter, not here, so it also covers saved rules.
 *
 * Built via `compile()` (`../compile.ts`) exactly like `autoAck.ts` — no
 * hand-rolled node/edge assembly — which is what keeps each installed
 * automation `decompile()`-able back into the friendly builder UI.
 */
import { compile, type WorkflowForm, type FormBlock } from '../compile';
import type { AutomationTemplate, BuiltAutomation, ParamSpec } from './types';
import { RATE_LIMIT_MAX_ACTIONS_MIN, RATE_LIMIT_MAX_ACTIONS_MAX } from '../../../types/automation';
import { asSourceIds, asChannelSelection } from './helpers';

/** `sourceMulti` fields store a plain array of source ids (mirrors autoAck.ts). */
/** This template only ever relays via ONE source/channel per side — take the first pick. */
function firstSourceId(v: unknown): string | undefined {
  return asSourceIds(v)[0];
}
function firstChannel(v: unknown): { name: string; protocol?: string } | undefined {
  return asChannelSelection(v)[0];
}

/** A blank/non-integer/out-of-range override is ignored — falls back to the template default. */
function normalizeRateLimitMax(v: unknown): number | undefined {
  if (v === '' || v == null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n)) return undefined;
  if (n < RATE_LIMIT_MAX_ACTIONS_MIN || n > RATE_LIMIT_MAX_ACTIONS_MAX) return undefined;
  return n;
}

const DEFAULT_RATE_LIMIT_MAX_ACTIONS = 20;

/**
 * Loop guards (#6667): block text holding "MT@" / "MC@" anywhere EXCEPT right
 * after "[". Every relay starts with its tag, so `^` still blocks each echo,
 * and a MeshCore sender prefix ("Name: MT@…") is blocked by the space. Only a
 * MeshCore mention, `@[MT@alice]` / `@[MC@bob]`, passes. Case-insensitive,
 * like the old `notContains` guards. Migration 256 rewrites saved stock rules
 * to these exact strings.
 */
export const BRIDGE_GUARD_MT = '(?i)(^|[^\\[])MT@';
export const BRIDGE_GUARD_MC = '(?i)(^|[^\\[])MC@';

const PARAMS: ParamSpec[] = [
  {
    name: 'mtSource', label: 'Meshtastic source', kind: 'sourceMulti', protocolFilter: 'meshtastic',
    help: 'The Meshtastic connection to bridge. Leave none selected to relay from/to any Meshtastic source.',
  },
  {
    name: 'mtChannel', label: 'Meshtastic channel', kind: 'channelMulti', protocolFilter: 'meshtastic',
    help: 'The Meshtastic channel to bridge. Leave none selected to relay on any channel.',
  },
  {
    name: 'mcSource', label: 'MeshCore source', kind: 'sourceMulti', protocolFilter: 'meshcore',
    help: 'The MeshCore connection to bridge. Leave none selected to relay from/to any MeshCore source.',
  },
  {
    name: 'mcChannel', label: 'MeshCore channel', kind: 'channelMulti', protocolFilter: 'meshcore',
    help: 'The MeshCore channel to bridge. Leave none selected to relay on any channel.',
  },
  {
    name: 'rateLimitMax', label: 'Max relays per minute', kind: 'number', advanced: true,
    placeholder: String(DEFAULT_RATE_LIMIT_MAX_ACTIONS),
    help: `Flood guard shared by both directions — caps each rule at this many relays per 60-second window. Leave blank for the default (${DEFAULT_RATE_LIMIT_MAX_ACTIONS}).`,
  },
];

interface DirectionSpec {
  /** Only relay messages arriving from this source. Unset = any source. */
  triggerSource?: string;
  /** Only relay messages arriving on this channel. Unset = any channel. */
  triggerChannel?: { name: string; protocol?: string };
  /** Relay to this source. Unset = the triggering source (rarely what you want for a bridge). */
  sendSource?: string;
  /** Relay to this channel. Unset = the triggering channel. */
  sendChannel?: { name: string; protocol?: string };
  rateLimitMax?: number;
}

/**
 * One direction of the bridge: WHEN a channel message arrives (not a DM, and
 * not already carrying either protocol tag) THEN relay it, tagged, to the
 * other side.
 *
 * `portnum` is deliberately OMITTED from the trigger — see autoAck.ts's own
 * comment on the same point: any portnum param makes messageMatchesFilter /
 * meshCoreMessageMatchesFilter treat the trigger as Meshtastic-only, which
 * would make this cross-protocol bridge blind to the MeshCore half.
 */
function buildDirectionForm(spec: DirectionSpec): WorkflowForm {
  const triggerParams: Record<string, unknown> = {
    rateLimit: { maxActions: spec.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX_ACTIONS, windowSeconds: 60 },
    // Opt out of the engine's #3914 self-origin guard (automationEngineService.ts
    // includesSelfOrigin()) — otherwise a message the operator types directly on
    // the bridged node never reaches this trigger at all. Safe here because the
    // `notRegex` MT@/MC@ conditions below are this bridge's own loop guard (#4694).
    includeSelf: true,
  };
  if (spec.triggerChannel) triggerParams.channels = [spec.triggerChannel];

  const conditions: FormBlock[] = [];
  if (spec.triggerSource) conditions.push({ type: 'condition.sourceFilter', params: { sourceIds: [spec.triggerSource] } });
  // Channel broadcast only — a DM was never meant for the other mesh.
  conditions.push({ type: 'condition.numeric', params: { field: 'isDM', op: '==', value: '0' } });
  // Loop guard (see file header): never relay something that already carries
  // either side's tag — that's either our own echo or the other direction's
  // relay bouncing straight back. No lookaround: the evaluator compiles with
  // RE2 (src/utils/safeRegex.ts), which rejects it, and `notRegex` fails
  // closed on a bad pattern, so a lookahead guard would block every message.
  conditions.push({ type: 'condition.string', params: { field: 'text', op: 'notRegex', value: BRIDGE_GUARD_MT } });
  conditions.push({ type: 'condition.string', params: { field: 'text', op: 'notRegex', value: BRIDGE_GUARD_MC } });

  // `replyContext` (triggerContext.ts) marks a Meshtastic tapback/reply with a
  // "↩️ reacted:"/"↩️ reply:" prefix — MeshCore has no reply-id field to relay
  // real threading onto (#4697), so without this a threaded MT reply/reaction
  // shows up on the MC side as an unrelated standalone message. Blank/absent
  // on every other trigger (plain messages, and the MC→MT direction, since
  // MeshCore has no tapback/reply concept of its own), so it's harmless there.
  const actionParams: Record<string, unknown> = {
    text: '{{ trigger.protocolShort }}@{{ trigger.fromName }}: {{ trigger.replyContext }}{{ trigger.text }}',
  };
  if (spec.sendSource) actionParams.sourceIds = [spec.sendSource];
  if (spec.sendChannel) actionParams.channels = [spec.sendChannel];

  return {
    trigger: { type: 'trigger.message', params: triggerParams },
    rules: [{ conditions, actions: [{ type: 'action.sendMessage', params: actionParams }] }],
    combine: null,
  };
}

function build(values: Record<string, unknown>): BuiltAutomation[] {
  const mtSource = firstSourceId(values.mtSource);
  const mtChannel = firstChannel(values.mtChannel);
  const mcSource = firstSourceId(values.mcSource);
  const mcChannel = firstChannel(values.mcChannel);
  const rateLimitMax = normalizeRateLimitMax(values.rateLimitMax);

  const mtToMc: BuiltAutomation = {
    name: 'MT_to_MC_Bridge',
    description: 'Relays Meshtastic channel messages to MeshCore, tagged "MT@sender: ". Installs disabled — review the source/channel selection before enabling.',
    config: compile(buildDirectionForm({
      triggerSource: mtSource,
      triggerChannel: mtChannel,
      sendSource: mcSource,
      sendChannel: mcChannel,
      rateLimitMax,
    })),
  };

  const mcToMt: BuiltAutomation = {
    name: 'MC_to_MT_Bridge',
    description: 'Relays MeshCore channel messages to Meshtastic, tagged "MC@sender: ". Installs disabled — review the source/channel selection before enabling.',
    config: compile(buildDirectionForm({
      triggerSource: mcSource,
      triggerChannel: mcChannel,
      sendSource: mtSource,
      sendChannel: mtChannel,
      rateLimitMax,
    })),
  };

  return [mtToMc, mcToMt];
}

export const bridgeTemplate: AutomationTemplate = {
  id: 'mt-mc-bridge',
  name: 'MT↔MC Bridge',
  description: 'Relay channel messages both ways between a Meshtastic channel and a MeshCore channel, tagged with their protocol of origin. Installs a matched pair of automations (disabled) with a built-in loop guard.',
  icon: 'bidirectional',
  tags: ['Bridge', 'MeshCore', 'Relay'],
  params: PARAMS,
  multi: true,
  build,
};
