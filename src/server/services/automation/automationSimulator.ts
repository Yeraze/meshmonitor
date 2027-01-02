/**
 * Automation simulator (#3653) — dry-run evaluation behind the in-app "Test"
 * feature and the no-hardware system tests.
 *
 * Runs a (validated) automation graph against a user-supplied synthetic trigger
 * event, with:
 *   - a recording ActionDeps (no message sent / node touched / Apprise POST) —
 *     each action returns its fully-resolved params instead of doing IO;
 *   - a stub NodeDataProvider that overlays caller-supplied node facts + latest
 *     telemetry on top of the live DB (so node and telemetry conditions resolve);
 *   - a recording VariableResolver that reads through to real stored values (with
 *     optional overrides) but records writes instead of persisting them.
 *
 * It returns the full execution trace (trigger match, per-condition verdicts,
 * branch routing, resolved action params, simulated variable writes) and writes
 * NO run-log row. The live event-bus path (automationEngineService) is untouched.
 */
import { planMeshCoreTextParts } from '../../utils/meshcoreSplitPlan.js';
import { planAutomatedTextParts } from '../../utils/automatedTextSplit.js';
import { MESHTASTIC_MAX_TEXT_BYTES } from '../../../utils/messageSplitLimits.js';
import { sourceManagerRegistry } from '../../sourceManagerRegistry.js';
import { isMeshtasticManager, isMeshCoreManager } from '../../sourceManagerTypes.js';
import { automatedSenderNameMaxBytes } from '../../utils/meshcoreSenderNameRequest.js';
import {
  categoryOf,
  stepOutputNameOf,
  type AutomationGraph,
  type AutomationNode,
} from '../../../types/automation.js';
import type { DbMessage } from '../../../services/database.js';
import type { AutomationVariablesRepository } from '../../../db/repositories/automationVariables.js';
import { VariableResolver, type VarContext, type SetResult } from './variableResolver.js';
import type { DecodedValue } from './variableCodec.js';
import { evaluateGraph } from './graphEvaluator.js';
import { evaluateCondition } from './conditionEvaluator.js';
import { executeAction, actionStepDetail, type ActionDeps } from './actionExecutor.js';
import {
  buildMessageContext,
  buildNodeContext,
  buildMeshCoreNodeContext,
  buildTelemetryContext,
  buildMeshBeaconContext,
  buildSystemContext,
  buildGeofenceContext,
  buildBecameMobileContext,
  buildLeftHomeContext,
  messageMatchesFilter,
  BROADCAST_ADDR,
  type TriggerContext,
  type SystemEvent,
} from './triggerContext.js';
import { parseScriptOutput } from '../../utils/scriptRunner.js';
import { haversineKm, geofenceCenter, normalizeGeofenceParams, type GeofenceMode } from './geo.js';
import {
  varContextFromTrigger,
  resolveOperand,
  createStepOutputs,
  type EngineEvalContext,
  type NodeDataProvider,
  type NodeFacts,
} from './engineContext.js';

export type SimEventKind =
  | 'message' | 'nodeUpdated' | 'nodeDiscovered' | 'telemetry' | 'system' | 'geofence' | 'becameMobile' | 'leftHome' | 'schedule' | 'meshBeacon';

/** Synthetic trigger event the caller fills in (Test form / system test). */
export interface SimEventInput {
  kind: SimEventKind;
  sourceId?: string | null;
  // message
  text?: string;
  from?: number;
  to?: number;
  channel?: number;
  channelName?: string;
  portnum?: number;
  packetId?: number;
  hopStart?: number;
  hopLimit?: number;
  snr?: number;
  rssi?: number;
  viaMqtt?: boolean;
  /** Sender set the Meshtastic is_automation bit (#6449). */
  isAutomation?: boolean;
  // node
  nodeNum?: number;
  changed?: string[];
  /** #5534: MeshCore packet hash for node events (packetId above doubles for Meshtastic). */
  packetHash?: string;
  /**
   * #5595: a public key makes a nodeDiscovered / nodeUpdated dry run a MeshCore
   * event (MeshCore has no node number), so the MeshCore-only tokens below can
   * be previewed. Same meaning as the live payload (MeshCoreNodeEventFacts).
   */
  publicKey?: string;
  name?: string;
  advType?: number;
  hops?: number;
  routeHops?: number;
  lastHeard?: number;
  // telemetry
  telemetryType?: string;
  value?: number;
  unit?: string;
  // meshBeacon (#3854)
  message?: string;
  offerChannelName?: string;
  offerRegion?: number;
  offerPreset?: number;
  // system
  event?: string;
  reason?: string;
  latestVersion?: string;
  currentVersion?: string;
  // becameMobile / leftHome
  previousMobile?: number;
  mobile?: number;
  distanceMeters?: number;
  thresholdMeters?: number;
  homeLat?: number;
  homeLon?: number;
}

export interface SimResult {
  matched: boolean;
  status: 'completed' | 'failed' | 'skipped';
  triggerType: string;
  fields: Record<string, unknown>;
  conditionResults: Record<string, boolean>;
  actions: Array<{ nodeId: string; type: string; ok: boolean; resolvedParams?: unknown; error?: string }>;
  variableWrites: Array<{ name: string; op: string; value?: unknown }>;
  steps: Array<{ nodeId: string; type: string; outcome: string; error?: string }>;
}

export interface SimulateOptions {
  graph: AutomationGraph;
  event: SimEventInput;
  /** Subject-node fact overrides (battery, role, name, position…). */
  node?: Partial<NodeFacts>;
  /** Latest-telemetry overrides keyed by metric (e.g. { temperature: 31 }). */
  telemetry?: Record<string, number>;
  /** Variable value overrides keyed by variable name. */
  variables?: Record<string, unknown>;
  varsRepo: AutomationVariablesRepository;
  /** Live data provider read through for any field the caller didn't override. */
  liveData?: NodeDataProvider;
  now?: number;
  maxActions?: number;
  /** Id of the saved automation being tested, so a self-disable stops the dry run like a real one (#5445). */
  automationId?: string;
  /**
   * Read-only automation lookup for action.setAutomationEnabled (#5445): reports
   * an unknown id and the target's current state without writing anything.
   * Absent = every id is treated as existing and currently disabled.
   */
  lookupAutomation?: (id: string) => Promise<{ id: string; name: string; enabled: boolean } | null>;
  /**
   * Read-only lookup of a source's forwarding master switch for
   * action.setSourceForwardingEnabled (#5537). Absent = every source exists
   * with forwarding on.
   */
  lookupSourceForwarding?: (sourceId: string) => Promise<{ id: string; name: string; enabled: boolean } | null>;
  /**
   * Sample stdout for "Run a script" steps that store a run output (#5636),
   * keyed by the step's output name. The dry run never runs a script, so this
   * is what such a step "printed": it is parsed exactly as real stdout is
   * (JSON when it parses, text otherwise) and later steps render it through
   * `{{ steps.<name>.output }}`. A step with no sample prints nothing.
   */
  stepOutputs?: Record<string, string>;
}

/** ActionDeps that perform no IO — each call resolves to its received params. */
function recordingDeps(
  lookupAutomation?: SimulateOptions['lookupAutomation'],
  lookupSourceForwarding?: SimulateOptions['lookupSourceForwarding'],
): ActionDeps {
  return {
    // Dry-run must never change an automation — report what WOULD change (#5445).
    async setAutomationEnabled({ automationId, mode, enabled }) {
      const row = lookupAutomation
        ? await lookupAutomation(automationId)
        : { id: automationId, name: '', enabled: false };
      if (!row) return null;
      const previous = Boolean(row.enabled);
      return { automationId: row.id, name: row.name, previous, enabled: mode === 'toggle' ? !previous : Boolean(enabled) };
    },
    // Dry-run must never flip a source's forwarding switch (#5537) — report
    // what WOULD change, reading the current state without writing it.
    async setSourceForwardingEnabled({ sourceId, mode, enabled }) {
      const row = lookupSourceForwarding
        ? await lookupSourceForwarding(sourceId)
        : { id: sourceId, name: '', enabled: true };
      if (!row) return null;
      const previous = Boolean(row.enabled);
      return { sourceId: row.id, sourceName: row.name, previous, enabled: mode === 'toggle' ? !previous : Boolean(enabled) };
    },
    async sendMessage(a) {
      // #6316/#6330: report how many parts a split would send. Nothing is sent.
      let plannedParts: number | undefined;
      if (a.splitLongMessages) {
        const m = a.sourceId ? sourceManagerRegistry.getManager(a.sourceId) : undefined;
        const meshtastic = typeof a.destination === 'number' || (m !== undefined && isMeshtasticManager(m));
        plannedParts = meshtastic
          ? planAutomatedTextParts(a.text, { maxBytes: MESHTASTIC_MAX_TEXT_BYTES, split: true }).parts.length
          : planMeshCoreTextParts(a.text, {
              isDm: typeof a.destination === 'string', split: true,
              // #6341 P4: a sender name sets the cap to the smaller of raw and normal.
              maxBytesOverride: a.senderName && typeof a.destination !== 'string'
                ? automatedSenderNameMaxBytes(a.senderName, m && isMeshCoreManager(m) ? m.getLocalNode()?.name : undefined)
                : undefined,
            }).parts.length;
      }
      return { action: 'sendMessage', ...a, ...(plannedParts !== undefined ? { plannedParts } : {}) };
    },
    async sendTapback(a) { return { action: 'tapback', ...a }; },
    async manageNode(a) { return { action: 'nodeManage', ...a }; },
    async requestData(a) { return { action: 'requestData', ...a }; },
    // Dry-run must never trace or use up a path's interval: report the path only.
    async runScheduledTrace(a) { return { action: 'tracePathSchedule', sourceId: a.sourceId, publicKey: a.path.publicKey, label: a.path.label, intervalMinutes: a.path.intervalMinutes, hashBytes: a.path.hashBytes, autoReturn: a.autoReturn, dryRun: true }; },
    // Dry-run must never actually reboot a device — report the resolved params.
    async rebootDevice(a) { return { action: 'deviceReboot', ...a }; },
    async notify(a) { return { action: 'notify', ...a }; },
    // Dry-run must never write a waypoint or key the mesh — report the resolved params.
    async broadcastWaypoint(a) { return { action: 'broadcastWaypoint', ...a }; },
    // #6566: the Test panel never calls the AI endpoint. A sample output for
    // the step (set below) stands in for the summary.
    async summarizeChannels() { return { messageCount: 0, summary: '(AI summary — not generated in a test run)' }; },
    // Dry-run must never spawn a process — report success without executing.
    async runScript() { return { success: true, stdout: '' }; },
    // Dry-run must never actually wait — resolve the pause instantly.
    async sleep() { /* no real wait in the simulator */ },
  };
}

/** Overlay caller-supplied node facts / telemetry on top of the live provider. */
function stubData(
  node: Partial<NodeFacts> | undefined,
  telemetry: Record<string, number> | undefined,
  live: NodeDataProvider | undefined,
): NodeDataProvider {
  return {
    async getNode(sourceId, nodeNum) {
      const liveNode = live ? await live.getNode(sourceId, nodeNum).catch(() => null) : null;
      if (!node) return liveNode;
      return { nodeNum, ...(liveNode ?? {}), ...node } as NodeFacts;
    },
    async getTelemetry(sourceId, nodeNum, type) {
      if (telemetry && Object.prototype.hasOwnProperty.call(telemetry, type)) {
        return Number(telemetry[type]);
      }
      return live ? live.getTelemetry(sourceId, nodeNum, type).catch(() => null) : null;
    },
    async getChannelName(sourceId, channelIndex) {
      return live?.getChannelName ? live.getChannelName(sourceId, channelIndex).catch(() => null) : null;
    },
    async getChannels(sourceId) {
      return live?.getChannels ? live.getChannels(sourceId).catch(() => []) : [];
    },
    async getSourceProtocol(sourceId) {
      return live?.getSourceProtocol ? live.getSourceProtocol(sourceId).catch(() => null) : null;
    },
    // Read-only: aiSummarize uses it to match MQTT sources to Meshtastic channels.
    async getSourceType(sourceId) {
      return live?.getSourceType ? live.getSourceType(sourceId).catch(() => null) : null;
    },
    // Read-only: the Test panel reports a send the airtime cutoff would hold
    // back right now. Fails open like the live engine.
    async getAirtimeGate(sourceId) {
      return live?.getAirtimeGate ? live.getAirtimeGate(sourceId).catch(() => null) : null;
    },
  };
}

/** VariableResolver that reads real values (with overrides) but records writes. */
class SimVariableResolver extends VariableResolver {
  public readonly writes: Array<{ name: string; op: string; value?: unknown }> = [];
  constructor(repo: AutomationVariablesRepository, private readonly overrides: Record<string, unknown> = {}) {
    super(repo);
  }
  async getValue(name: string, ctx: VarContext, now: number = Date.now()): Promise<DecodedValue> {
    if (Object.prototype.hasOwnProperty.call(this.overrides, name)) {
      const v = this.overrides[name];
      return (v == null ? null : v) as DecodedValue;
    }
    return super.getValue(name, ctx, now);
  }
  /**
   * Record the write without persisting it — but only if a real run would
   * accept it (#5636). A dry run that reported success for an unknown,
   * read-only or wrong-type variable hid the failure until the rule was live.
   */
  async setValue(name: string, value: unknown, ctx: VarContext = {}): Promise<SetResult> {
    const check = await this.checkSet(name, value, ctx);
    if (!check.ok) return check;
    this.writes.push({ name, op: 'set', value });
    return { ok: true };
  }
  async setFlag(name: string, ctx: VarContext = {}): Promise<SetResult> {
    const check = await this.checkSet(name, true, ctx);
    if (!check.ok) return check;
    this.writes.push({ name, op: 'flag' });
    return { ok: true };
  }
  async clearFlag(name: string, ctx: VarContext = {}): Promise<SetResult> {
    const check = await this.checkClear(name, ctx);
    if (!check.ok) return check;
    this.writes.push({ name, op: 'clear' });
    return { ok: true };
  }
  async increment(name: string, delta: number, ctx: VarContext = {}, now: number = Date.now()): Promise<SetResult> {
    const check = await this.checkIncrement(name, delta, ctx, now);
    if (!check.ok) return check;
    this.writes.push({ name, op: 'increment', value: delta });
    return { ok: true };
  }
}

/** Mirror of the engine's flow.setVar handling, routed through the sim resolver. */
async function simApplySetVar(node: AutomationNode, ctx: EngineEvalContext): Promise<void> {
  const p = (node.params ?? {}) as Record<string, unknown>;
  const name = String(p.variable ?? '');
  if (!name) return;
  const op = String(p.op ?? 'set');
  let r: SetResult;
  if (op === 'clear') {
    r = await ctx.vars.clearFlag(name, ctx.varCtx);
  } else if (op === 'flag') {
    r = await ctx.vars.setFlag(name, ctx.varCtx, ctx.now);
  } else if (op === 'increment') {
    const delta = Number(await resolveOperand(ctx, p.value ?? 1)) || 1;
    r = await ctx.vars.increment(name, delta, ctx.varCtx, ctx.now);
  } else {
    const value = await resolveOperand(ctx, p.value);
    r = await ctx.vars.setValue(name, value, ctx.varCtx, ctx.now);
  }
  if (!r.ok) throw new Error(r.error);
}

/** Build a synthetic DbMessage from a message sim-event. */
function synthMessage(ev: SimEventInput, sourceId: string | null): DbMessage {
  const from = Number(ev.from ?? 0);
  const to = Number(ev.to ?? BROADCAST_ADDR);
  const packetId = Number(ev.packetId ?? 1);
  return {
    id: `${sourceId ?? 'default'}_${from}_${packetId}`,
    fromNodeNum: from,
    toNodeNum: to,
    fromNodeId: `!${(from >>> 0).toString(16).padStart(8, '0')}`,
    toNodeId: to === BROADCAST_ADDR ? '!ffffffff' : `!${(to >>> 0).toString(16).padStart(8, '0')}`,
    text: ev.text ?? '',
    channel: Number(ev.channel ?? 0),
    portnum: Number(ev.portnum ?? 1),
    hopStart: ev.hopStart,
    hopLimit: ev.hopLimit,
    rxSnr: ev.snr,
    rxRssi: ev.rssi,
    viaMqtt: ev.viaMqtt,
    isAutomation: ev.isAutomation === true ? true : undefined,
    timestamp: 0,
    createdAt: 0,
  } as unknown as DbMessage;
}

interface BuiltContext { ctx: TriggerContext; matched: boolean; }

/** Build the trigger context + prefilter verdict for the given sim event. */
function buildContext(graph: AutomationGraph, ev: SimEventInput, node: Partial<NodeFacts> | undefined, now: number): BuiltContext {
  const sourceId = ev.sourceId ?? 'default';
  const triggerNode = graph.nodes.find((n) => categoryOf(n.type) === 'trigger');
  const params = (triggerNode?.params ?? {}) as Record<string, unknown>;

  switch (ev.kind) {
    case 'message': {
      const msg = synthMessage(ev, sourceId);
      // Dry-run: the tester supplies the channel name directly (no per-source DB
      // lookup), so name-based filters and the universal channelName/senderLabel
      // tokens can be previewed. fromName is best-effort from the supplied node.
      return {
        ctx: buildMessageContext(msg, sourceId, now, {
          channelName: ev.channelName,
          fromName: node?.longName || node?.shortName || undefined,
        }),
        matched: messageMatchesFilter(msg, params, ev.channelName),
      };
    }
    case 'nodeDiscovered':
    case 'nodeUpdated': {
      const kind = ev.kind === 'nodeDiscovered' ? 'trigger.nodeDiscovered' : 'trigger.nodeUpdated';
      if (ev.publicKey) {
        // #5595: MeshCore-shaped event — the same builder the live engine uses.
        return {
          ctx: buildMeshCoreNodeContext(
            kind, String(ev.publicKey), ev.changed ?? [], sourceId, now,
            { packetHash: ev.packetHash }, ev.name,
            { advType: ev.advType, hops: ev.hops, routeHops: ev.routeHops, lastHeard: ev.lastHeard },
          ),
          matched: true,
        };
      }
      return {
        ctx: buildNodeContext(kind, Number(ev.nodeNum ?? 0), ev.changed ?? [], sourceId, now, {
          packetId: ev.packetId,
          packetHash: ev.packetHash,
        }),
        matched: true,
      };
    }
    case 'telemetry': {
      const type = String(ev.telemetryType ?? '');
      const want = params.telemetryType;
      const matched = want == null || want === '' || want === type;
      return { ctx: buildTelemetryContext(Number(ev.nodeNum ?? 0), type, Number(ev.value ?? 0), ev.unit, sourceId, now), matched };
    }
    case 'meshBeacon': {
      const message = String(ev.message ?? '');
      const offer = {
        channelName: ev.offerChannelName ? String(ev.offerChannelName) : undefined,
        region: ev.offerRegion != null ? Number(ev.offerRegion) : undefined,
        preset: ev.offerPreset != null ? Number(ev.offerPreset) : undefined,
      };
      const hasOffer = Boolean(offer.channelName || offer.region || offer.preset !== undefined);
      // Mirror the live filter in AutomationEngineService.onMeshBeacon.
      const want = params.messageContains;
      const matched = (!params.requireOffer || hasOffer)
        && (want == null || want === '' || message.toLowerCase().includes(String(want).toLowerCase()));
      return { ctx: buildMeshBeaconContext(Number(ev.nodeNum ?? 0), message, offer, sourceId, now), matched };
    }
    case 'system': {
      const event = String(ev.event ?? 'bootup') as SystemEvent;
      const want = params.event;
      const matched = want == null || want === '' || want === event;
      const extra = { latestVersion: ev.latestVersion, currentVersion: ev.currentVersion };
      return { ctx: buildSystemContext(event, sourceId, ev.nodeNum ?? null, ev.reason, now, extra), matched };
    }
    case 'geofence': {
      const mode = (String(params.event ?? 'enter') as GeofenceMode);
      const lat = Number(node?.latitude ?? 0);
      const lon = Number(node?.longitude ?? 0);
      const shape = normalizeGeofenceParams(params);
      const center = shape ? geofenceCenter(shape) : { lat, lng: lon };
      const distanceKm = haversineKm(lat, lon, center.lat, center.lng);
      // Preview: assume the configured crossing occurred; conditions still run
      // against the supplied position. matched=true so the trace is informative.
      return { ctx: buildGeofenceContext(Number(ev.nodeNum ?? 0), mode, lat, lon, distanceKm, sourceId, now), matched: true };
    }
    case 'becameMobile': {
      const nodeNum = Number(ev.nodeNum ?? 0);
      // Mirror live checkBecameMobile: empty/missing nodeNums never matches.
      const want = Array.isArray(params.nodeNums) ? (params.nodeNums as unknown[]).map(Number) : [];
      const matched = want.length > 0 && want.includes(nodeNum);
      return {
        ctx: buildBecameMobileContext(
          nodeNum,
          node?.latitude,
          node?.longitude,
          Number(ev.previousMobile ?? 0),
          Number(ev.mobile ?? 1),
          sourceId,
          now,
        ),
        matched,
      };
    }
    case 'leftHome': {
      const nodeNum = Number(ev.nodeNum ?? 0);
      // Mirror live checkLeftHome: must be on the watch list AND beyond the
      // automation's threshold. Test events never override thresholdMeters —
      // that always comes from the trigger params (default 300).
      const want = Array.isArray(params.nodeNums) ? (params.nodeNums as unknown[]).map(Number) : [];
      const thresholdMeters = Number(params.thresholdMeters ?? 300);
      const thrOk = Number.isFinite(thresholdMeters) && thresholdMeters > 0;

      const curLat = node?.latitude;
      const curLon = node?.longitude;
      const homeLatRaw = ev.homeLat;
      const homeLonRaw = ev.homeLon;
      const hasCoordinates =
        curLat != null && Number.isFinite(Number(curLat)) &&
        curLon != null && Number.isFinite(Number(curLon)) &&
        homeLatRaw != null && Number.isFinite(Number(homeLatRaw)) &&
        homeLonRaw != null && Number.isFinite(Number(homeLonRaw));

      let latitude: number;
      let longitude: number;
      let homeLat: number;
      let homeLon: number;
      let distanceMeters: number;
      let distanceSource: 'coordinates' | 'distance' | 'none';

      if (hasCoordinates) {
        // Coordinates win over a typed distance (home + current position).
        latitude = Number(curLat);
        longitude = Number(curLon);
        homeLat = Number(homeLatRaw);
        homeLon = Number(homeLonRaw);
        distanceMeters = haversineKm(latitude, longitude, homeLat, homeLon) * 1000;
        distanceSource = 'coordinates';
      } else if (ev.distanceMeters != null && Number.isFinite(Number(ev.distanceMeters))) {
        distanceMeters = Number(ev.distanceMeters);
        latitude = Number(curLat ?? 0);
        longitude = Number(curLon ?? 0);
        homeLat = Number(homeLatRaw ?? latitude);
        homeLon = Number(homeLonRaw ?? longitude);
        distanceSource = 'distance';
      } else {
        // Nothing usable → treat as still at home.
        latitude = Number(curLat ?? 0);
        longitude = Number(curLon ?? 0);
        homeLat = Number(homeLatRaw ?? latitude);
        homeLon = Number(homeLonRaw ?? longitude);
        distanceMeters = 0;
        distanceSource = 'none';
      }

      const onList = want.length > 0 && want.includes(nodeNum);
      const beyond = thrOk && distanceMeters > thresholdMeters;
      const ctx = buildLeftHomeContext(
        nodeNum, latitude, longitude, homeLat, homeLon, distanceMeters, thresholdMeters, sourceId, now,
      );
      // Surface which input path won so the Test panel / result can explain it.
      ctx.fields.distanceSource = distanceSource;
      return { ctx, matched: onList && beyond };
    }
    case 'schedule':
      // No mesh payload — a cron tick. Assume it fires so the downstream
      // conditions/actions can be dry-run. (Live cron firing is not yet wired.)
      return {
        ctx: { triggerType: 'trigger.schedule', sourceId, subjectNodeNum: null, timestamp: now, fields: { sourceId, timestamp: now } },
        matched: true,
      };
    default:
      return { ctx: buildSystemContext('bootup', sourceId, null, undefined, now), matched: false };
  }
}

/**
 * Dry-run an automation graph against a synthetic event and return the full trace.
 * Performs no IO and writes no run-log row.
 */
export async function simulateAutomation(opts: SimulateOptions): Promise<SimResult> {
  const now = opts.now ?? Date.now();
  const { ctx, matched } = buildContext(opts.graph, opts.event, opts.node, now);
  const typeById = new Map(opts.graph.nodes.map((n) => [n.id, n.type as string]));

  if (!matched) {
    return {
      matched: false, status: 'skipped', triggerType: ctx.triggerType, fields: ctx.fields,
      conditionResults: {}, actions: [], variableWrites: [], steps: [],
    };
  }

  const deps = recordingDeps(opts.lookupAutomation, opts.lookupSourceForwarding);
  const vars = new SimVariableResolver(opts.varsRepo, opts.variables ?? {});
  const data = stubData(opts.node, opts.telemetry, opts.liveData);
  const evalCtx: EngineEvalContext = {
    trigger: ctx, vars, data, varCtx: varContextFromTrigger(ctx), now, automationId: opts.automationId,
    stepOutputs: createStepOutputs(),
    dryRun: true,
  };

  // #5636: a "Run a script" step that stores a run output "prints" its sample.
  // Still no process is spawned — the sample goes through the same parser real
  // stdout does, then through the real executor.
  const samples = opts.stepOutputs ?? {};
  const depsFor = (n: AutomationNode): ActionDeps => {
    const name = stepOutputNameOf(n);
    if (!name || !Object.prototype.hasOwnProperty.call(samples, name)) return deps;
    if (n.type === 'action.aiSummarize') {
      const summary = String(samples[name] ?? '');
      return { ...deps, summarizeChannels: async () => ({ messageCount: 0, summary }) };
    }
    const stdout = String(samples[name] ?? '');
    return { ...deps, runScript: async () => ({ success: true, stdout, returnValue: parseScriptOutput(stdout).returnValue }) };
  };

  const result = await evaluateGraph(opts.graph, evalCtx, {
    evaluateCondition: (n, c) => evaluateCondition(n, c),
    executeAction: (n, c) => executeAction(n, c, depsFor(n)),
    applySetVar: (n, c) => simApplySetVar(n, c),
    stepDetail: (n, v) => actionStepDetail(n, v),
    haltReason: (c) => c.halt?.reason,
  }, { maxActions: opts.maxActions });

  const status = result.actions.some((a) => !a.ok) ? 'failed' : 'completed';
  return {
    matched: true,
    status,
    triggerType: ctx.triggerType,
    fields: ctx.fields,
    conditionResults: result.conditionResults,
    actions: result.actions.map((a) => ({
      nodeId: a.nodeId, type: typeById.get(a.nodeId) ?? '', ok: a.ok, resolvedParams: a.value, error: a.error,
    })),
    variableWrites: vars.writes,
    steps: result.steps,
  };
}
