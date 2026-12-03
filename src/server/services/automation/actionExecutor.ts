/**
 * Action executor (#3653, §4/§5).
 *
 * Turns an `action.*` node + EngineEvalContext into a concrete IO call. All mesh
 * IO is behind the `ActionDeps` interface so the param interpolation and routing
 * logic (DM vs channel, target source/node resolution, tapback replyId) is
 * unit-tested without a live node. The real deps wiring lives in meshActionDeps.ts.
 */
import {
  type AutomationNode,
  type AutomationEnableMode,
  AUTOMATION_DELAY_MAX_SECONDS,
  WAYPOINT_AUTOMATION_MAX_EXPIRE_HOURS,
  WAYPOINT_KEY_MAX_LENGTH,
  parseSendMaxAttempts,
  parseAutomationEnabledFlag,
  STEP_OUTPUT_MAX_BYTES,
  stepOutputNameOf,
  AI_SUMMARY_DEFAULT_LOOKBACK_HOURS,
} from '../../../types/automation.js';
import { parseHopLimitOverride } from '../../../utils/hopLimitOverride.js';
import { type EngineEvalContext, type AirtimeGateVerdict, interpolateAsync, resolveOperand, capStepOutput } from './engineContext.js';
import { logger } from '../../../utils/logger.js';
import { isTxDisabledError } from '../../errors/txDisabledError.js';
import { hopCountEmoji } from '../../../utils/hopEmoji.js';
import { REPLY_CONTEXT_REPLY } from '../../../utils/replyContext.js';
import {
  bridgeRelayDirection,
  lookupRelayedFromMeshCore,
  lookupRelayedFromMeshtastic,
  recordRelayedFromMeshCore,
  recordRelayedFromMeshtastic,
  resolveBridgedMention,
} from './bridgeReplyMap.js';
import { tokenizeArgvTemplate } from '../../utils/argvTokenizer.js';
import { type MeshCoreAdvertMode, LEGACY_MESHCORE_ADVERT_MODE, resolveMeshCoreAdvertMode } from '../../../types/meshcoreAdvert.js';
import { parseTracePathEntry, type TracePathEntry } from '../../../types/tracePathSchedule.js';
import type { SummarizeRequest, SummarizeResult, SummaryTarget } from '../aiSummaryService.js';
import { isMqttSourceType } from '../../../db/repositories/sources.js';

export type NodeManageOp = 'favorite' | 'unfavorite' | 'ignore' | 'unignore' | 'delete';

/** Safe request/operation a `action.requestData` can ask a node/mesh to perform (#3835). */
export type NodeRequestOp = 'telemetry' | 'position' | 'traceroute' | 'nodeinfo' | 'neighbors' | 'advert';
export type TelemetryKind = 'device' | 'environment' | 'airQuality' | 'power';

export interface ActionDeps {
  sendMessage(a: {
    sourceId: string | null;
    text: string;
    channel: number;
    /** Meshtastic: a node number. MeshCore: a contact public-key string (#4018). */
    destination?: number | string;
    replyId?: number;
    /** MeshCore scope/region override (#3833). undefined = inherit channel/default;
     *  '' = explicit unscoped; non-empty = that region. Ignored by Meshtastic. */
    scopeOverride?: string | null;
    /** Split a long message into up to 3 marked parts instead of cutting it (MeshCore #6316, Meshtastic #6330). */
    splitLongMessages?: boolean;
    /** MeshCore channel sends only (#6341 P4): send under this name when the source allows it. Ignored elsewhere. */
    senderName?: string;
    /**
     * App-level DM resend cap (#4340 Phase 3), 1–3. Absent = one direct send —
     * today's behaviour for every existing automation. Honoured ONLY for a
     * Meshtastic DM: the retry machinery is MessageQueueService, which hardcodes
     * maxAttempts=1 for channel sends, and MeshCore has no queue at all. See
     * meshActionDeps.sendTextVia.
     */
    maxAttempts?: number;
    /**
     * Hop-limit override (#5121), 0–7. Absent = the node's own hop limit.
     * Meshtastic only; capped at the node's configured value. 0 sends once
     * with no ACK request and no queue retry.
     */
    hopLimitOverride?: number;
    /**
     * Reticulum/LXMF only (#6143): the LXMF hash of the message this send
     * replies to. Set when "Reply to the triggering message" is ticked on a
     * Reticulum target. Ignored by Meshtastic/MeshCore, which thread replies
     * via the packet id / `@[name]` mention instead.
     */
    replyToHash?: string;
  }): Promise<unknown>;
  sendTapback(a: {
    sourceId: string | null;
    emoji: string;
    channel?: number;
    destination?: number;
    replyId?: number;
    /** Hop-limit override (#5121) — see sendMessage. */
    hopLimitOverride?: number;
    /** MeshCore only (#5762): id of the received message to react to. */
    meshcoreMessageId?: string;
  }): Promise<unknown>;
  manageNode(a: { sourceId: string | null; nodeNum: number; op: NodeManageOp }): Promise<unknown>;
  /** Ask a node/mesh for data or to announce (#3835). `target` is raw — a node # for
   *  Meshtastic, a public key for MeshCore; '' for `advert` (no target). */
  requestData(a: {
    sourceId: string | null;
    op: NodeRequestOp;
    target: string;
    channel: number;
    telemetryType?: TelemetryKind;
    /** MeshCore advert reach for op `advert` (Meshtastic ignores it). */
    advertMode?: MeshCoreAdvertMode;
  }): Promise<unknown>;
  /**
   * Run one path of an `action.tracePathSchedule` block on one source (#5723).
   * The real implementation decides whether the path is due and under the
   * source's hourly cap, records the run, and sends at most one trace. The
   * dry run reports what it would do and neither records nor sends.
   */
  runScheduledTrace(a: {
    sourceId: string;
    /** Stable identity of this path across runs and restarts. */
    pathKey: string;
    path: TracePathEntry;
    autoReturn: boolean;
  }): Promise<unknown>;
  /** Reboot the physical device behind a source (#3995). `seconds` is the
   *  Meshtastic reboot delay; MeshCore ignores it. `targetNodeNum` (#4126) is an
   *  optional remote node to reboot over the mesh via the Meshtastic session-passkey
   *  admin mechanism — omitted = reboot the source's locally-connected node.
   *  Throws on an unreachable/unsupported source so the run-log records a failed step. */
  rebootDevice(a: { sourceId: string | null; seconds?: number; targetNodeNum?: number }): Promise<unknown>;
  notify(a: { sourceId: string | null; title: string; body: string; type?: string; urls?: string[] }): Promise<unknown>;
  /** Run a user script file (in $DATA_DIR/scripts) with the given env. Never throws — returns the outcome.
   *  `scriptArgs` is the already-tokenized argv the executor built from the
   *  action's Arguments field. Omitted or empty means the script runs with no
   *  argv beyond the interpreter + script path. */
  runScript(a: { scriptPath: string; scriptArgs?: string[]; env: Record<string, string>; timeoutMs?: number }):
    Promise<{ success: boolean; returnValue?: unknown; stdout: string; error?: string }>;
  /**
   * Summarize channel messages with the configured AI endpoint (#6566). Sends
   * nothing over the mesh. Returns `skipped` without calling the endpoint
   * when there are fewer than `minMessages` messages.
   */
  summarizeChannels(a: SummarizeRequest): Promise<SummarizeResult>;
  /** When this automation last completed a run (epoch ms), or null. For the "since last run" window. */
  lastCompletedRunAt?(automationId: string): Promise<number | null>;
  /**
   * Upsert and (maybe) send an automation-owned Meshtastic waypoint (#5482).
   * The dep enforces the 30-minute per-waypoint floor from the persisted
   * `lastBroadcastAt` and `onlyWhenChanged`, returning a skip result for
   * either; it throws TxDisabledError when the source cannot transmit.
   */
  broadcastWaypoint(a: {
    sourceId: string;
    /** `<automationId>:<waypointKey>`. */
    automationKey: string;
    latitude: number;
    longitude: number;
    name: string;
    description: string;
    icon: string | null;
    /** Epoch seconds, or null for no expiry. */
    expireAt: number | null;
    channel: number;
    /** 0-7, or null = the node's configured hop limit. */
    hopLimit: number | null;
    onlyWhenChanged: boolean;
  }): Promise<unknown>;
  /** Pause for `ms` (action.delay). Optional/injectable so tests don't wait in real time. */
  sleep?(ms: number): Promise<void>;
  /**
   * Enable / disable / toggle an automation by id (#5445). `enabled` is set only
   * for mode 'set'. Resolves null when no automation has that id. Optional: the
   * live engine supplies it (it owns the reload), the simulator supplies a
   * no-write stand-in, and a deps object without it fails the step cleanly.
   */
  setAutomationEnabled?(a: { automationId: string; mode: AutomationEnableMode; enabled?: boolean }):
    Promise<SetAutomationEnabledResult | null>;
  /**
   * Turn a source's Message Forwarding master switch on / off / toggle
   * (#5537). `enabled` is set only for mode 'set'. Resolves null when no source
   * has that id. Sends nothing and leaves the forwarding rate limiter alone.
   * Optional: a deps object without it fails the step cleanly.
   */
  setSourceForwardingEnabled?(a: { sourceId: string; mode: AutomationEnableMode; enabled?: boolean }):
    Promise<SetSourceForwardingEnabledResult | null>;
}

/** What {@link ActionDeps.setSourceForwardingEnabled} reports back (#5537). */
export interface SetSourceForwardingEnabledResult {
  sourceId: string;
  sourceName: string;
  previous: boolean;
  enabled: boolean;
}

/** What {@link ActionDeps.setAutomationEnabled} reports back (#5445). */
export interface SetAutomationEnabledResult {
  automationId: string;
  name: string;
  /** State before the action ran. */
  previous: boolean;
  /** State after the action ran. */
  enabled: boolean;
}

/**
 * The persistable run-log summary for an action's result (#5445), wired into the
 * evaluator's `stepDetail` hook. Only action.setAutomationEnabled and
 * action.setSourceForwardingEnabled (#5537) opt in today:
 * its resolved target and new state are the audit trail for a rule that changes
 * other rules, and they are small. Other actions return undefined so their
 * stored run-log rows stay exactly as before.
 */
export function actionStepDetail(node: AutomationNode, value: unknown): Record<string, unknown> | undefined {
  if (value == null || typeof value !== 'object') return undefined;
  // Airtime cutoff: say what was held back and why. Whitelisted fields only —
  // a dry-run skip carries the rendered text, which must not reach the run log.
  const airtime = airtimeStepDetail(value);
  if (airtime) return airtime;
  const v = value as Record<string, unknown>;
  // #5636: an empty send that was held back, with why.
  if (v.emptySend === true && typeof v.reason === 'string') return { skipped: true, reason: v.reason };
  // #5636: say the run output was cut. Never the output itself.
  if (node.type === 'action.runScript') {
    return v.outputTruncated === true
      ? { reason: `output "${String(v.outputName)}" was cut to ${STEP_OUTPUT_MAX_BYTES / 1024} KiB for this run` }
      : undefined;
  }
  // #6566: counts only, never the summary text.
  if (node.type === 'action.aiSummarize') {
    if (v.skipped === true) return { skipped: true, messageCount: v.messageCount };
    return {
      messageCount: v.messageCount,
      ...(v.model ? { model: v.model } : {}),
      ...(v.droppedForLength ? { droppedForLength: v.droppedForLength } : {}),
    };
  }
  if (node.type === 'action.setSourceForwardingEnabled') {
    return { sourceId: v.sourceId, sourceName: v.sourceName, mode: v.mode, enabled: v.enabled, previous: v.previous };
  }
  if (node.type !== 'action.setAutomationEnabled') return undefined;
  return { automationId: v.automationId, name: v.name, mode: v.mode, enabled: v.enabled, previous: v.previous };
}

/**
 * Run-log detail for an airtime-cutoff skip: one skip, an all-skipped array
 * (`sourceIds` lists every held-back source), or a partial array where some
 * targets sent (`partial: true`, `airtimeSkipped` lists the held-back ones).
 * Undefined when the cutoff played no part.
 */
function airtimeStepDetail(value: unknown): Record<string, unknown> | undefined {
  const pick = (k: AirtimeSkip) => ({
    skipped: true, airtimeCutoff: true, sourceId: k.sourceId,
    channelUtilization: k.channelUtilization, threshold: k.threshold, reason: k.reason,
  });
  if (!Array.isArray(value)) return isAirtimeSkip(value) ? pick(value) : undefined;
  const skips = value.filter(isAirtimeSkip);
  if (skips.length === 0) return undefined;
  const sids = [...new Set(skips.map((k) => k.sourceId))];
  if (skips.length === value.length) {
    return sids.length === 1 && skips.length === 1
      ? pick(skips[0])
      : { skipped: true, airtimeCutoff: true, sourceIds: sids, reason: `airtime cutoff held back every send (${sids.join(', ')}): ${skips[0].reason}` };
  }
  return {
    partial: true,
    airtimeCutoff: true,
    airtimeSkipped: sids,
    reason: `partly sent: the airtime cutoff held back ${skips.length} of ${value.length} sends (${sids.join(', ')})`,
  };
}

/**
 * Build the env a `runScript` action exposes to the script: a generic
 * MM_TRIGGER_TYPE / MM_SOURCE_ID / MM_NODE_NUM / MM_TIMESTAMP plus every trigger
 * field as MM_<UPPER_SNAKE> (objects/arrays JSON-stringified, nulls skipped), and
 * message-compatible aliases (MESSAGE/FROM_NODE/…) so existing scripts still work.
 * Does NOT include process.env — runScript merges that itself.
 */
export function triggerEnv(ctx: EngineEvalContext): Record<string, string> {
  const fields = ctx.trigger.fields ?? {};
  const enc = (v: unknown): string => (typeof v === 'object' ? JSON.stringify(v) : String(v));
  const env: Record<string, string> = {
    MM_TRIGGER_TYPE: String(ctx.trigger.triggerType ?? ''),
    MM_SOURCE_ID: ctx.trigger.sourceId ?? '',
    MM_TIMESTAMP: String(ctx.trigger.timestamp ?? ''),
  };
  if (ctx.trigger.subjectNodeNum != null) env.MM_NODE_NUM = String(ctx.trigger.subjectNodeNum);
  const toEnvKey = (k: string) =>
    'MM_' + k.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/[^A-Za-z0-9]+/g, '_').toUpperCase();
  for (const [k, v] of Object.entries(fields)) {
    if (v == null) continue;
    env[toEnvKey(k)] = enc(v);
  }
  const alias = (key: string, v: unknown) => { if (v != null) env[key] = enc(v); };
  alias('MESSAGE', fields.text);
  alias('FROM_NODE', fields.from);
  alias('PACKET_ID', fields.packetId);
  alias('CHANNEL', fields.channel);
  alias('SNR', fields.snr);
  alias('RSSI', fields.rssi);
  return env;
}

/** Target source for an action: explicit param wins, else the trigger's source. */
function targetSource(node: AutomationNode, ctx: EngineEvalContext): string | null {
  const p = node.params ?? {};
  const s = (p as Record<string, unknown>).sourceId;
  return typeof s === 'string' && s.length > 0 ? s : ctx.trigger.sourceId;
}

async function num(ctx: EngineEvalContext, raw: unknown): Promise<number | undefined> {
  if (raw == null) return undefined;
  const v = await resolveOperand(ctx, raw);
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
}

/** Like `num`, but resolves to a trimmed string — for MeshCore pubkey targets (#4018). */
async function str(ctx: EngineEvalContext, raw: unknown): Promise<string | undefined> {
  if (raw == null) return undefined;
  const v = await resolveOperand(ctx, raw);
  const s = String(v).trim();
  return s.length > 0 ? s : undefined;
}

/**
 * True when the action's target source speaks MeshCore. Best-effort: when the
 * data provider can't report a protocol (older callers / tests), returns false
 * so behavior is unchanged. Used to skip Meshtastic-only actions (tapback,
 * node favorite/ignore admin) on MeshCore sources as a recorded no-op instead
 * of letting the deps throw — now that MeshCore messages also trigger the
 * engine (#3833), a trigger.message automation can match MeshCore traffic.
 */
async function isMeshCoreSource(ctx: EngineEvalContext, sourceId: string | null): Promise<boolean> {
  if (!sourceId) return false;
  return (await ctx.data.getSourceProtocol?.(sourceId)) === 'meshcore';
}

/**
 * True when the action's target source speaks Reticulum (LXMF) (#6143). Same
 * best-effort contract as {@link isMeshCoreSource}: a provider that can't report
 * a protocol returns false, so behavior is unchanged. Reticulum is its own
 * protocol — Meshtastic/MeshCore-only actions (tapback, node manage, request
 * data, device reboot) are recorded no-ops on it, and a send resolves the DM
 * target as an LXMF hash string rather than a node number.
 */
async function isReticulumSource(ctx: EngineEvalContext, sourceId: string | null): Promise<boolean> {
  if (!sourceId) return false;
  return (await ctx.data.getSourceProtocol?.(sourceId)) === 'reticulum';
}

/**
 * Run a mesh-send action dep call and push its result into `results`. A
 * `TxDisabledError` from a TX-disabled Meshtastic source (#4294) is caught and
 * converted into the file's existing skip shape — mirroring the MeshCore-
 * unsupported skips above — so the run stays `status: 'completed'` instead of
 * failing. Any other error rethrows, preserving existing failure behavior.
 */
async function pushOrSkipTxDisabled<T>(results: unknown[], fn: () => Promise<T>): Promise<void> {
  try {
    results.push(await fn());
  } catch (error) {
    if (isTxDisabledError(error)) {
      results.push({ skipped: true, reason: 'TX_DISABLED' });
      return;
    }
    throw error;
  }
}

/** What an action records when the airtime cutoff held its send back. */
export interface AirtimeSkip {
  skipped: true;
  airtimeCutoff: true;
  sourceId: string;
  channelUtilization: number | null;
  threshold: number;
  reason: string;
  /** Dry run only: the text that would have been sent, for the Test panel. */
  text?: string;
}

/** True for a result the airtime cutoff produced. The one test every caller shares. */
export function isAirtimeSkip(v: unknown): v is AirtimeSkip {
  return v != null && typeof v === 'object' && (v as { airtimeCutoff?: unknown }).airtimeCutoff === true
    && (v as { skipped?: unknown }).skipped === true;
}

/**
 * True when an action's result is airtime skips only: one skip, or an array
 * of results that are all skips. A mixed array (some sent, some skipped)
 * is not, so the rule's cooldown keeps its stamp.
 */
export function isAllAirtimeSkipped(v: unknown): boolean {
  if (Array.isArray(v)) return v.length > 0 && v.every(isAirtimeSkip);
  return isAirtimeSkip(v);
}

function pct(n: number | null): string {
  return n == null ? '?' : String(Math.round(n * 10) / 10);
}

/**
 * Ask the source's airtime cutoff whether this send may go. Returns the skip
 * to record, or null to send. Fails open: no provider hook, a null verdict
 * (MeshCore / Reticulum / MQTT / not connected) or a throw all send.
 *
 * A manual "Run now" ignores the cutoff — the user asked for this send — but
 * still asks, so the run log can say the cutoff was bypassed.
 */
async function airtimeGate(ctx: EngineEvalContext, sid: string | null): Promise<AirtimeSkip | null> {
  if (!sid || !ctx.data.getAirtimeGate) return null;
  let verdict: AirtimeGateVerdict | null;
  try {
    verdict = await ctx.data.getAirtimeGate(sid);
  } catch {
    return null;
  }
  if (!verdict || !verdict.gated) return null;
  const figures = `channel utilization ${pct(verdict.channelUtilization)}% is over the ${pct(verdict.threshold)}% cutoff`;
  if (ctx.manual) {
    const bypassed = ctx.airtimeBypassed ?? (ctx.airtimeBypassed = []);
    if (!bypassed.some((b) => b.sourceId === sid)) {
      bypassed.push({ sourceId: sid, channelUtilization: verdict.channelUtilization, threshold: verdict.threshold });
    }
    logger.info(`[AutomationEngine] Run now ignored the airtime cutoff on ${sid}: ${figures}`);
    return null;
  }
  return {
    skipped: true,
    airtimeCutoff: true,
    sourceId: sid,
    channelUtilization: verdict.channelUtilization,
    threshold: verdict.threshold,
    reason: `airtime cutoff: ${figures}, so nothing was sent`,
  };
}

/**
 * {@link pushOrSkipTxDisabled} behind the airtime cutoff: when the source is
 * over its cutoff the dep is never called and an {@link AirtimeSkip} is
 * recorded instead. Checked per target, so one busy source does not hold
 * back a quiet one. `extra` rides on the skip (the dry run's rendered text).
 */
async function pushOrSkipMesh<T>(
  results: unknown[],
  ctx: EngineEvalContext,
  sid: string | null,
  fn: () => Promise<T>,
  extra?: { text?: string },
): Promise<void> {
  const skip = await airtimeGate(ctx, sid);
  if (skip) {
    results.push(ctx.dryRun && extra?.text != null ? { ...skip, text: extra.text } : skip);
    return;
  }
  await pushOrSkipTxDisabled(results, fn);
}

/**
 * Result of a send held back by the empty-send rule (#5636): nothing reached
 * the deps. Same `{ skipped, reason }` shape as the MeshCore / TX-disabled
 * skips; `emptySend` lets {@link actionStepDetail} put the reason in the run log.
 */
function emptySendSkip(reason: string): { skipped: true; emptySend: true; reason: string } {
  return { skipped: true, emptySend: true, reason };
}

/**
 * Execute an action node against the injected deps. Throws on unknown action
 * type or missing required data; the graph evaluator catches and records it.
 */
export async function executeAction(node: AutomationNode, ctx: EngineEvalContext, deps: ActionDeps): Promise<unknown> {
  const p = (node.params ?? {}) as Record<string, unknown>;
  const sourceId = targetSource(node, ctx);
  const triggerChannel = Number(ctx.trigger.fields.channel ?? 0) || 0;
  const isDM = ctx.trigger.fields.isDM === true;

  switch (node.type) {
    case 'action.nothing':
      return undefined; // no-op — used so a rule can contribute only its IF result to a FINALLY step

    case 'action.delay': {
      // Bounded, in-process pause that serializes with the sequential executor:
      // later actions in the chain wait for it. Clamped to [0, MAX]; not durable
      // across a restart (the run is in-memory).
      const raw = Number((p as Record<string, unknown>).seconds);
      const seconds = Number.isFinite(raw) ? Math.max(0, Math.min(AUTOMATION_DELAY_MAX_SECONDS, Math.floor(raw))) : 0;
      if (seconds > 0) {
        const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
        await sleep(seconds * 1000);
      }
      return { delayedSeconds: seconds };
    }

    case 'action.aiSummarize': {
      // #6566. Resolve the selected unified channels to local slots per
      // source, the same way action.sendMessage does. Reticulum has no
      // channels; MQTT and other sources are read as Meshtastic. An MQTT
      // source (`mqtt_broker`/`mqtt_bridge`) carries Meshtastic channels, so a
      // `meshtastic` selection matches it; `getSourceProtocol` alone reports it
      // as 'other'. checkSummarizeReadPermissions (automationRoutes) applies
      // the same rule. Read-only: TX paths keep using getSourceProtocol.
      const sourceIds = Array.isArray(p.sourceIds) ? (p.sourceIds as unknown[]).map(String).filter(Boolean) : [];
      const channelSel = Array.isArray(p.channels)
        ? (p.channels as Array<Record<string, unknown>>).map((c) => ({ name: String(c?.name ?? ''), protocol: String(c?.protocol ?? '') }))
        : [];
      if (sourceIds.length === 0 || channelSel.length === 0) throw new Error('action.aiSummarize: pick at least one source and one channel');
      const targets: SummaryTarget[] = [];
      for (const sid of sourceIds) {
        const proto = isMqttSourceType(await ctx.data.getSourceType?.(sid))
          ? 'meshtastic'
          : ((await ctx.data.getSourceProtocol?.(sid)) ?? null);
        if (proto === 'reticulum') continue;
        const protocol = proto === 'meshcore' ? 'meshcore' : 'meshtastic';
        const srcChannels = (await ctx.data.getChannels?.(sid)) ?? [];
        for (const sel of channelSel) {
          if (sel.protocol && proto && sel.protocol !== proto) continue;
          const match = srcChannels.find((c) => c.name.toLowerCase() === sel.name.toLowerCase() && c.role !== 0);
          if (match) targets.push({ sourceId: sid, protocol, channel: match.id, channelName: match.name });
        }
      }
      if (targets.length === 0) throw new Error('action.aiSummarize: none of the selected channels exist on the selected source(s)');

      const hoursRaw = Number(p.lookbackHours);
      const hours = Number.isFinite(hoursRaw) && hoursRaw > 0 ? hoursRaw : AI_SUMMARY_DEFAULT_LOOKBACK_HOURS;
      let sinceMs = ctx.now - hours * 3_600_000;
      if (p.window === 'sinceLastRun' && ctx.automationId && deps.lastCompletedRunAt) {
        // The last completed run, else the lookback. A skipped run writes no
        // run-log row, so its messages carry over to the next one.
        const last = await deps.lastCompletedRunAt(ctx.automationId);
        if (last != null && last < ctx.now) sinceMs = last;
      }
      const minRaw = Number(p.minMessages);
      const maxLenRaw = Number(p.maxLength);
      const maxInRaw = Number(p.maxInputChars);
      const outputName = stepOutputNameOf(node);
      const prompt = typeof p.prompt === 'string' && p.prompt.trim() ? await interpolateAsync(p.prompt, ctx) : undefined;

      let result: SummarizeResult;
      try {
        result = await deps.summarizeChannels({
          targets,
          sinceMs,
          excludeAutomated: p.excludeAutomated !== false,
          minMessages: Number.isFinite(minRaw) && minRaw > 0 ? Math.floor(minRaw) : 1,
          ...(prompt ? { prompt } : {}),
          ...(Number.isFinite(maxLenRaw) && maxLenRaw > 0 ? { maxLength: Math.floor(maxLenRaw) } : {}),
          ...(Number.isFinite(maxInRaw) && maxInRaw > 0 ? { maxInputChars: Math.floor(maxInRaw) } : {}),
        });
      } catch (err) {
        if (outputName) ctx.stepOutputs?.set(outputName, { ok: false });
        throw err;
      }
      if (result.skipped) {
        // Too quiet to summarize: stop the run so the Notify step after this
        // does not send an empty summary, and keep a scheduled tick out of
        // the run log.
        if (outputName) ctx.stepOutputs?.set(outputName, { ok: false });
        ctx.idleActions = (ctx.idleActions ?? 0) + 1;
        ctx.halt = { reason: `only ${result.messageCount} message(s) in the window, so nothing was summarized` };
        return { skipped: true, messageCount: result.messageCount };
      }
      if (outputName && ctx.stepOutputs) {
        ctx.stepOutputs.set(outputName, { ok: true, output: capStepOutput(result.summary ?? '').value });
      }
      return {
        messageCount: result.messageCount,
        channels: targets.length,
        sinceMs,
        ...(result.model ? { model: result.model } : {}),
        ...(result.droppedForLength ? { droppedForLength: result.droppedForLength } : {}),
        ...(ctx.dryRun ? { summary: result.summary } : {}),
      };
    }

    case 'action.runScript': {
      const scriptPath = String(p.scriptPath ?? '');
      if (!scriptPath) throw new Error('action.runScript: no scriptPath');
      const timeoutMs = p.timeoutSeconds != null && Number.isFinite(Number(p.timeoutSeconds))
        ? Math.max(1, Number(p.timeoutSeconds)) * 1000 : undefined;

      // Arguments field: split the author's template into argv with shell-style
      // quote handling FIRST, then interpolate {{ var.x }} / {{ trigger.field }}
      // inside each element (#6650, same rule as #6090's expandScriptArgsTokens).
      // `trigger.*` is mesh-controlled text; expanding before splitting let its
      // quotes and spaces add argv elements. An unterminated quote fails the
      // action cleanly so the run-log records why rather than silently
      // truncating argv.
      const rawArgs = typeof p.args === 'string' ? p.args : '';
      let scriptArgs: string[] | undefined;
      if (rawArgs.trim().length > 0) {
        let parts: string[];
        try {
          parts = tokenizeArgvTemplate(rawArgs);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          throw new Error(`action.runScript: invalid arguments — ${reason}`, { cause: err });
        }
        const tokens: string[] = [];
        for (const part of parts) tokens.push(await interpolateAsync(part, ctx));
        if (tokens.length > 0) scriptArgs = tokens;
      }

      // Run-scoped output (#5636): the name later steps read as
      // {{ steps.<name>.output }}. Lenient at run time (a bad name stores
      // nothing); validateAutomationGraph rejects it at save time.
      const outputName = stepOutputNameOf(node);

      const result = await deps.runScript({ scriptPath, scriptArgs, env: triggerEnv(ctx), timeoutMs });
      if (!result.success) {
        // A failed script does not stop the run, so record the failure where a
        // later step can test it: {{ steps.<name>.ok }} renders "false".
        if (outputName) ctx.stepOutputs?.set(outputName, { ok: false });
        throw new Error(`script "${scriptPath}" failed: ${result.error ?? 'non-zero exit'}`);
      }
      // The script's JSON result, else its trimmed stdout.
      const value = result.returnValue !== undefined ? result.returnValue : result.stdout.trim();

      // Keep it for this run first, so a later step can still read it when the
      // variable write below fails.
      let outputTruncated = false;
      if (outputName && ctx.stepOutputs) {
        const capped = capStepOutput(value);
        outputTruncated = capped.truncated;
        ctx.stepOutputs.set(outputName, { ok: true, output: capped.value });
      }

      // Store it in a variable (usable later as {{ var.NAME.a.b }}). The write
      // can be refused — unknown variable, read-only, wrong type, or no node /
      // source to scope it by — and that used to pass silently (#5636). The
      // script did run, but the step fails so the run log and the Test panel
      // say the result was lost; later steps still run, as after any failure.
      const resultVar = typeof p.resultVariable === 'string' ? p.resultVariable : '';
      if (resultVar) {
        const stored = await ctx.vars.setValue(resultVar, value, ctx.varCtx, ctx.now);
        if (!stored.ok) {
          throw new Error(
            `script "${scriptPath}" ran, but its result was not stored in variable "${resultVar}": ${stored.error ?? 'write refused'}`,
          );
        }
      }
      return {
        scriptPath,
        success: true,
        returnValue: result.returnValue,
        ...(outputTruncated ? { outputName, outputTruncated: true } : {}),
      };
    }

    case 'action.sendMessage': {
      let text = await interpolateAsync(String(p.text ?? ''), ctx);
      // Empty-send rule (#5636): a message whose text renders to nothing is
      // never transmitted — DM or channel, every protocol, every target
      // source. Checked on the rendered template, before the MeshCore reply
      // mention below would wrap an empty body in "@[Name]: ".
      if (text.trim().length === 0) return emptySendSkip('the message text rendered empty, so nothing was sent');
      // Destination resolution is deferred into the per-source loop below (#4018):
      // a MeshCore DM target is a pubkey string, a Meshtastic DM target is a node
      // number, and which applies depends on each target source's protocol —
      // unconditionally coercing via Number() left MeshCore destinations always NaN.
      const rawTo = p.to;
      const replyId = p.replyToTrigger ? (ctx.trigger.fields.packetId as number | undefined) : await num(ctx, p.replyId);

      // #3973: "Reply to the triggering message" auto-mention for MeshCore.
      // MeshCore carries no per-packet id, so `replyId` is always undefined for a
      // MeshCore trigger and the packetId tapback below is a no-op. A reply is
      // instead expressed by prepending the app's `@[Name]: ` mention — matching
      // the in-app reply composer (MeshCoreMessageStream `handleReply`). We use the
      // universal `senderLabel` (#3978: fromName → channelName → id) so a channel
      // post with no name prefix still degrades to the channel name / id rather
      // than an empty `@[]`. Gated to `protocol === 'meshcore'`: Meshtastic has no
      // `@[ ]` convention and keeps its packetId tapback (its senderLabel is a
      // nodeNum/id that would be a meaningless mention).
      if (
        p.replyToTrigger
        && ctx.trigger.triggerType === 'trigger.message'
        && ctx.trigger.fields.protocol === 'meshcore'
      ) {
        const label = typeof ctx.trigger.fields.senderLabel === 'string'
          ? ctx.trigger.fields.senderLabel.trim()
          : '';
        if (label && !text.trimStart().startsWith('@[')) {
          text = `@[${label}]: ${text}`;
        }
      }
      const fallbackChannel = p.channel != null ? Number(p.channel) : triggerChannel;

      // MeshCore scope/region (#3833). Translate the selected mode into the
      // manager's `scopeOverride` contract: undefined = inherit (channel/default),
      // '' = explicit unscoped, non-empty = a named region. Meshtastic ignores it.
      // Only applied to channel/broadcast sends below — DMs keep inherit.
      let scopeOverride: string | null | undefined;
      switch (String(p.scopeMode ?? 'inherit')) {
        case 'unscoped':
          scopeOverride = '';
          break;
        case 'named': {
          const n = (await interpolateAsync(String(p.scopeName ?? ''), ctx)).trim();
          scopeOverride = n || undefined; // empty named → inherit
          break;
        }
        case 'trigger': {
          const tn = ctx.trigger.fields.scopeName;
          // `scopeCode` is only present in fields at all for a MeshCore message
          // trigger (buildMeshCoreMessageContext) — a schedule/telemetry/Meshtastic
          // trigger has no such key, and must inherit rather than be forced unscoped.
          const hasTriggerScope = 'scopeCode' in ctx.trigger.fields;
          if (typeof tn === 'string' && tn.length > 0) scopeOverride = tn; // resolved region name → match it
          else if (!hasTriggerScope) scopeOverride = undefined; // non-MeshCore trigger (no scope concept) → inherit
          // MeshCore message trigger with no resolvable region name: confirmed
          // unscoped (scopeCode 0), unresolvable (scopeCode null), OR scoped to a
          // region we can't name (scopeCode > 0, no known match). None can be
          // reproduced — the transport code is an HMAC keyed by the region name —
          // so reply unscoped rather than substitute the node's unrelated default
          // scope (#3998; previously inherited the default for the unmapped case, #3887).
          else scopeOverride = '';
          break;
        }
        default:
          scopeOverride = undefined; // inherit
      }
      // Only forward the key when set, so the default (inherit) call shape — and
      // thus the run-log resolvedParams and existing tests — is unchanged.
      const scopeArg = scopeOverride !== undefined ? { scopeOverride } : {};
      // #6316: only forward when on, so the default call shape is unchanged.
      const splitArg = p.splitLongMessages === true ? { splitLongMessages: true } : {};
      // #6341 P4: same rule. A literal name, not tokens; empty means none.
      const senderNameStr = typeof p.senderName === 'string' ? p.senderName.trim() : '';
      const splitArgWithName = senderNameStr ? { ...splitArg, senderName: senderNameStr } : splitArg;

      // #4340 Phase 3. Only forward the key when set, so the default (unset)
      // call shape — and thus the run-log resolvedParams and every existing
      // test — is unchanged. Same trick as scopeArg above.
      const attempts = parseSendMaxAttempts(p.maxAttempts);
      const attemptsArg = attempts !== undefined ? { maxAttempts: attempts } : {};
      // #5121: absent/blank/'inherit' leaves hopLimitArg empty, so every stored
      // automation keeps sending at the node's own hop limit.
      const hopLimit = parseHopLimitOverride(p.hopLimit);
      const hopLimitArg = hopLimit !== undefined ? { hopLimitOverride: hopLimit } : {};

      // Target sources: explicit multi-select, else the legacy single source /
      // the triggering source.
      const sourceIds = Array.isArray(p.sourceIds) && p.sourceIds.length > 0
        ? (p.sourceIds as unknown[]).map(String)
        : [sourceId];

      // Selected unified channels (protocol + name). When set, send to each
      // source on each selected channel it carries — but only channels of the
      // source's own protocol (MeshCore "gauntlet" ≠ Meshtastic "gauntlet").
      // A channel absent on a source is skipped (source×channel matrix).
      const channelSel = Array.isArray(p.channels)
        ? (p.channels as Array<Record<string, unknown>>).map((c) => ({ name: String(c?.name ?? ''), protocol: String(c?.protocol ?? '') }))
        : [];
      const results: unknown[] = [];

      // MT↔MC Bridge reply threading (#6667). A relay is spotted by its
      // rendered "MT@"/"MC@" tag, so saved Bridge rules pick this up unedited.
      // Only a channel send to the OTHER protocol is touched, and only its
      // text/replyId — never the number of sends.
      const tf = ctx.trigger.fields;
      const bridgeDir = ctx.trigger.triggerType === 'trigger.message' ? bridgeRelayDirection(tf, text) : null;
      const bridgeRender = (patch: Record<string, unknown>) => interpolateAsync(String(p.text ?? ''), {
        ...ctx, trigger: { ...ctx.trigger, fields: { ...tf, ...patch } },
      });
      const bridgeSend = async (sid: string | null, targetMeshCore: boolean, channel: number): Promise<{ text: string; replyId: number | undefined }> => {
        // MT→MC: a Meshtastic reply to a packet the bridge relayed from
        // MeshCore mentions that MeshCore sender instead of "↩️ reply: ".
        if (bridgeDir === 'mt-to-mc' && targetMeshCore && tf.replyContext === REPLY_CONTEXT_REPLY && typeof tf.replyId === 'number') {
          const name = lookupRelayedFromMeshCore(ctx.trigger.sourceId, tf.replyId, Date.now());
          if (name) return { text: await bridgeRender({ replyContext: `@[${name}] ` }), replyId };
        }
        // MC→MT: MeshCore text that mentions a relayed Meshtastic sender
        // threads onto their last relayed packet, minus the mention token.
        if (bridgeDir === 'mc-to-mt' && !targetMeshCore && replyId === undefined && typeof tf.text === 'string' && tf.isTapback !== true) {
          const now = Date.now();
          const hit = resolveBridgedMention(tf.text, (name) => lookupRelayedFromMeshtastic(sid, channel, name, now));
          if (hit) return { text: await bridgeRender({ text: hit.stripped }), replyId: hit.value };
        }
        return { text, replyId };
      };
      // Remember what this relay sent so a later reply can find it. Skipped in
      // the simulator, and for a send that was skipped or failed.
      let bridgeRelayedToMeshCore = false;
      const bridgeRecord = (sid: string | null, targetMeshCore: boolean, before: number) => {
        if (!bridgeDir || ctx.dryRun || results.length <= before) return;
        const r = results[results.length - 1];
        if (r == null || r === false || (typeof r === 'object' && (r as { skipped?: unknown }).skipped === true)) return;
        if (bridgeDir === 'mt-to-mc' && targetMeshCore) bridgeRelayedToMeshCore = true;
        // Only a direct Meshtastic send returns its packet id; a split or
        // queued send does not, so a reply to it keeps today's prefix.
        if (bridgeDir === 'mc-to-mt' && !targetMeshCore && typeof r === 'number' && typeof tf.fromName === 'string') {
          recordRelayedFromMeshCore(sid, r, tf.fromName, Date.now());
        }
      };

      for (const sid of sourceIds) {
        const proto = (await ctx.data.getSourceProtocol?.(sid)) ?? null;
        const meshcore = proto === 'meshcore';

        // Reticulum/LXMF (#6143): every message is a direct address-to-address
        // send — there are NO channels and no broadcast. A send therefore needs
        // a destination LXMF hash (resolved as a string, never through num()).
        // With none, record a clear skip rather than falling back to a channel
        // broadcast the way Meshtastic/MeshCore do. "On channels" is ignored.
        if (proto === 'reticulum') {
          const to = rawTo == null ? undefined : await str(ctx, rawTo);
          if (to == null) {
            results.push({
              skipped: true,
              reason: 'Reticulum/LXMF has no channels, so a message needs a destination address — none resolved, nothing was sent',
            });
            continue;
          }
          // "Reply to the triggering message" → set the outgoing replyToHash to
          // the triggering LXMF message's own hash (carried on the context).
          const triggerHash = ctx.trigger.fields.messageHash;
          const replyToHashArg = p.replyToTrigger
            && ctx.trigger.triggerType === 'trigger.message'
            && typeof triggerHash === 'string' && triggerHash.length > 0
            ? { replyToHash: triggerHash }
            : {};
          await pushOrSkipMesh(results, ctx, sid, () => deps.sendMessage({ sourceId: sid, text, channel: fallbackChannel, destination: to, ...replyToHashArg }), { text });
          continue;
        }

        // MeshCore DM targets are contact public-key strings; Meshtastic DM
        // targets are node numbers (#4018) — resolve per the target source's
        // own protocol, not the trigger's. A `to` value can't be valid for both
        // at once, so a mixed-protocol multi-select whose `to` only makes sense
        // for one protocol falls back to a channel broadcast on the others —
        // a pre-existing per-source-multi-select design consequence, not new here.
        const destination = rawTo == null ? undefined : meshcore ? await str(ctx, rawTo) : await num(ctx, rawTo);

        if (destination != null || channelSel.length === 0) {
          // DM, or no unified-channel selection → single send on the fallback channel.
          // An EXPLICIT scope choice (unscoped / named / trigger) is honored on DMs
          // too (#4932): MeshCore floods DMs under the device's global scope (path
          // unknown), so the chosen scope governs a DM's propagation just as it does
          // a channel broadcast — dropping it forced DMs onto the source default.
          // 'inherit' still leaves scopeArg empty, so DMs default as before.
          if (destination != null || !bridgeDir) {
            await pushOrSkipMesh(results, ctx, sid, () => deps.sendMessage({ sourceId: sid, text, channel: fallbackChannel, destination, replyId, ...scopeArg, ...splitArgWithName, ...attemptsArg, ...hopLimitArg }), { text });
            continue;
          }
          const b = await bridgeSend(sid, meshcore, fallbackChannel);
          const before = results.length;
          await pushOrSkipMesh(results, ctx, sid, () => deps.sendMessage({ sourceId: sid, text: b.text, channel: fallbackChannel, destination, replyId: b.replyId, ...scopeArg, ...splitArgWithName, ...attemptsArg, ...hopLimitArg }), { text: b.text });
          bridgeRecord(sid, meshcore, before);
          continue;
        }
        const srcChannels = (await ctx.data.getChannels?.(sid)) ?? [];
        for (const sel of channelSel) {
          if (sel.protocol && proto && sel.protocol !== proto) continue; // wrong-protocol channel
          const match = srcChannels.find((c) => c.name.toLowerCase() === sel.name.toLowerCase() && c.role !== 0);
          if (!match) continue; // channel not present on this source
          if (!bridgeDir) {
            await pushOrSkipMesh(results, ctx, sid, () => deps.sendMessage({ sourceId: sid, text, channel: match.id, destination, replyId, ...scopeArg, ...splitArgWithName, ...attemptsArg, ...hopLimitArg }), { text });
            continue;
          }
          const b = await bridgeSend(sid, meshcore, match.id);
          const before = results.length;
          await pushOrSkipMesh(results, ctx, sid, () => deps.sendMessage({ sourceId: sid, text: b.text, channel: match.id, destination, replyId: b.replyId, ...scopeArg, ...splitArgWithName, ...attemptsArg, ...hopLimitArg }), { text: b.text });
          bridgeRecord(sid, meshcore, before);
        }
      }

      // MT→MC relay that reached MeshCore: remember this sender's packet so a
      // MeshCore `@[name]` reply can thread onto it.
      if (bridgeRelayedToMeshCore && typeof tf.fromName === 'string' && typeof tf.packetId === 'number' && typeof tf.channel === 'number') {
        recordRelayedFromMeshtastic(ctx.trigger.sourceId, tf.channel, tf.fromName, tf.packetId, Date.now());
      }

      // `results` only stays empty when every target source produced neither a DM
      // send nor a channel match — equivalent to (and simpler than) checking the
      // old single outer `destination`, now that resolution is per-source.
      if (channelSel.length > 0 && results.length === 0) {
        throw new Error('action.sendMessage: none of the selected channels exist on the selected source(s)');
      }
      // Unwrap the single-send case so the result shape (and run-log
      // resolvedParams) matches the original one-target behavior.
      return results.length === 1 ? results[0] : results;
    }

    case 'action.broadcastWaypoint': {
      // #5482. Identity fields (source, key) take `var.*` templates only: a
      // mesh-controlled `trigger.*` value in the key would let an inbound
      // message mint a new waypoint — each with its own fresh 30-minute floor —
      // per distinct value, which is a flood.
      const wpSource = (await interpolateAsync(String(p.sourceId ?? ''), ctx, { varsOnly: true })).trim();
      if (!wpSource) throw new Error('action.broadcastWaypoint: no source');
      const waypointKey = (await interpolateAsync(String(p.waypointKey ?? ''), ctx, { varsOnly: true })).trim();
      if (!waypointKey) throw new Error('action.broadcastWaypoint: no waypoint key (it may have resolved to blank)');
      if (waypointKey.length > WAYPOINT_KEY_MAX_LENGTH) {
        throw new Error(`action.broadcastWaypoint: waypoint key longer than ${WAYPOINT_KEY_MAX_LENGTH} characters`);
      }

      const coord = async (name: 'latitude' | 'longitude', limit: number): Promise<number> => {
        const raw = await resolveOperand(ctx, p[name]);
        const text = raw == null ? '' : String(raw).trim();
        const n = text === '' ? NaN : Number(text);
        if (!Number.isFinite(n) || n < -limit || n > limit) {
          throw new Error(`action.broadcastWaypoint: ${name} "${text}" is not a number in [-${limit}, ${limit}]`);
        }
        return n;
      };
      const latitude = await coord('latitude', 90);
      const longitude = await coord('longitude', 180);

      const name = await interpolateAsync(String(p.name ?? ''), ctx);
      const description = await interpolateAsync(String(p.description ?? ''), ctx);
      const iconText = (await interpolateAsync(String(p.icon ?? ''), ctx)).trim();
      const icon = iconText.length > 0 ? iconText : null;

      let expireAt: number | null = null;
      const rawExpire = await resolveOperand(ctx, p.expireHours);
      if (rawExpire != null && String(rawExpire).trim() !== '') {
        const hours = Number(String(rawExpire).trim());
        if (!Number.isFinite(hours) || hours <= 0 || hours > WAYPOINT_AUTOMATION_MAX_EXPIRE_HOURS) {
          throw new Error(`action.broadcastWaypoint: expireHours "${String(rawExpire)}" is not in (0, ${WAYPOINT_AUTOMATION_MAX_EXPIRE_HOURS}]`);
        }
        expireAt = Math.floor(ctx.now / 1000) + Math.round(hours * 3600);
      }

      const rawChannel = p.channel == null || p.channel === '' ? 0 : Number(p.channel);
      // Reject a bad slot rather than silently falling back to Primary (0).
      if (!Number.isInteger(rawChannel) || rawChannel < 0 || rawChannel > 7) {
        throw new Error(`action.broadcastWaypoint: channel "${String(p.channel)}" is not a slot from 0 to 7`);
      }
      const channel = rawChannel;
      const hopLimit = parseHopLimitOverride(p.hopLimit) ?? null;

      const results: unknown[] = [];
      // Airtime gate BEFORE the dep: the dep stamps the 30-minute floor, and a
      // skipped send must not use it up.
      await pushOrSkipMesh(results, ctx, wpSource, () => deps.broadcastWaypoint({
        sourceId: wpSource,
        automationKey: `${ctx.automationId ?? 'unsaved'}:${waypointKey}`,
        latitude,
        longitude,
        name,
        description,
        icon,
        expireAt,
        channel,
        hopLimit,
        onlyWhenChanged: p.onlyWhenChanged === true,
      }));
      return results[0];
    }

    case 'action.tapback': {
      // emojiMode (#4340): 'fixed' (default, and what an absent param means) uses the
      // configured emoji; 'hopCount' derives it from the triggering message's hop
      // count via the table AutoAcknowledge uses (src/utils/hopEmoji.ts).
      const hopMode = p.emojiMode === 'hopCount';
      let emoji: string;
      if (hopMode) {
        // Prefer the glyph the trigger context already resolved (#4594). A message
        // context computes it from hop count AND transport — an MQTT-sourced
        // message yields #️⃣ regardless of hops — so recomputing from `hops` alone
        // here would silently drop the transport dimension. The `hopCountEmoji`
        // fallback covers contexts that expose `hops` without `hopEmoji`; for
        // every message trigger the two agree by construction.
        const preresolved = ctx.trigger.fields.hopEmoji;
        const derived = typeof preresolved === 'string' && preresolved.length > 0
          ? preresolved
          : hopCountEmoji(ctx.trigger.fields.hops as number | null | undefined);
        if (derived === undefined) {
          // No hop information: a schedule/system trigger wired to a tapback, or a
          // message whose hopStart/hopLimit were absent. Record a no-op skip in the
          // same shape as the MeshCore/TX-disabled skips rather than throwing — a
          // throw would mark the whole run failed and spam the run log.
          return { skipped: true, reason: 'tapback emojiMode=hopCount: the trigger carries no hop count' };
        }
        emoji = derived;
      } else {
        emoji = String(p.emoji ?? '👍');
      }
      // Empty-send rule (#5636): a blank reaction is not sent.
      if (emoji.trim().length === 0) return emptySendSkip('the tapback emoji is blank, so nothing was sent');
      // Default replyId is the triggering packet; route the way the trigger arrived.
      const replyId = p.replyId != null ? await num(ctx, p.replyId) : (ctx.trigger.fields.packetId as number | undefined);
      const destination = isDM ? (ctx.trigger.fields.from as number | undefined) : undefined;
      const channel = isDM ? undefined : triggerChannel;
      const tapbackHopLimit = parseHopLimitOverride(p.hopLimit);
      const tapbackHopArg = tapbackHopLimit !== undefined ? { hopLimitOverride: tapbackHopLimit } : {};

      // Target sources: explicit multi-select, else the legacy single source /
      // the triggering source (mirrors action.sendMessage / action.requestData, #3996).
      const sourceIds = Array.isArray(p.sourceIds) && p.sourceIds.length > 0
        ? (p.sourceIds as unknown[]).map(String)
        : [sourceId];

      const results: unknown[] = [];
      for (const sid of sourceIds) {
        // Reticulum/LXMF has no tapback/reaction concept (#6143): recorded skip.
        if (await isReticulumSource(ctx, sid)) {
          results.push({ skipped: true, reason: 'tapback is not supported on Reticulum' });
          continue;
        }
        // MeshCore (#5762): react only to a MeshCore message this same source
        // received. Anything else is a recorded skip, not a failed run.
        if (await isMeshCoreSource(ctx, sid)) {
          // A reaction is not itself reactable (#5763): record the skip.
          if (ctx.trigger.fields.protocol === 'meshcore' && ctx.trigger.fields.isTapback === true) {
            results.push({ skipped: true, reason: 'meshcore reaction: TARGET_IS_REACTION' });
            continue;
          }
          const meshcoreMessageId = ctx.trigger.fields.meshcoreMessageId;
          if (ctx.trigger.fields.protocol !== 'meshcore' || sid !== ctx.trigger.sourceId || typeof meshcoreMessageId !== 'string') {
            results.push({ skipped: true, reason: 'tapback on MeshCore needs a triggering MeshCore message on the same source' });
            continue;
          }
          await pushOrSkipMesh(results, ctx, sid, () => deps.sendTapback({ sourceId: sid, emoji, meshcoreMessageId }));
          continue;
        }
        await pushOrSkipMesh(results, ctx, sid, () => deps.sendTapback({ sourceId: sid, emoji, channel, destination, replyId, ...tapbackHopArg }));
      }
      // Unwrap the single-target case so the result shape (and run-log
      // resolvedParams) matches the original one-target behavior.
      return results.length === 1 ? results[0] : results;
    }

    case 'action.nodeManage': {
      const op = String(p.op ?? '') as NodeManageOp;
      // Reticulum has no Meshtastic node numbers and no favorite/ignore/node DB
      // of this shape (#6143), so every nodeManage op is a recorded no-op on it
      // — checked before the node-number resolution so a Reticulum trigger
      // (no subject node number) records a skip rather than throwing.
      if (await isReticulumSource(ctx, sourceId)) {
        return { skipped: true, reason: `nodeManage:${op || '(none)'} is not supported on Reticulum` };
      }
      const nodeNum = p.nodeNum != null ? await num(ctx, p.nodeNum) : (ctx.trigger.subjectNodeNum ?? undefined);
      if (nodeNum == null) throw new Error('action.nodeManage: no target node');
      if (!['favorite', 'unfavorite', 'ignore', 'unignore', 'delete'].includes(op)) {
        throw new Error(`action.nodeManage: invalid op "${op}"`);
      }
      // favorite/ignore management rides a Meshtastic admin channel; MeshCore
      // managers have no such senders. `delete` is DB-level and works for any
      // source, so only gate the mesh-admin ops — skip (no-op) on MeshCore.
      if (op !== 'delete' && await isMeshCoreSource(ctx, sourceId)) {
        return { skipped: true, reason: `nodeManage:${op} is not supported on MeshCore` };
      }
      return deps.manageNode({ sourceId, nodeNum, op });
    }

    case 'action.requestData': {
      // Ask a node/mesh for data or to announce (#3835): telemetry / position /
      // traceroute / nodeinfo / neighbors / advert. Protocol-aware — ops a
      // protocol can't do are recorded no-ops (like tapback/nodeManage).
      const op = String(p.op ?? 'telemetry') as NodeRequestOp;
      const telemetryType = ['device', 'environment', 'airQuality', 'power'].includes(String(p.telemetryType))
        ? (String(p.telemetryType) as TelemetryKind) : undefined;
      const channel = (await num(ctx, p.channel)) ?? triggerChannel;
      // MeshCore advert reach. Absent = an action saved before the field
      // existed → flood (legacy); new blocks are seeded with zero_hop.
      const advertMode = op === 'advert'
        ? resolveMeshCoreAdvertMode(p.advertMode, LEGACY_MESHCORE_ADVERT_MODE)
        : undefined;

      // Target source(s): explicit multi-select else the trigger source — lets a
      // source-less schedule/system trigger pick which radio to send via.
      const sourceIds = Array.isArray(p.sourceIds) && p.sourceIds.length > 0
        ? (p.sourceIds as unknown[]).map(String)
        : [sourceId];

      const results: unknown[] = [];
      for (const sid of sourceIds) {
        // Reticulum has no telemetry/traceroute/nodeinfo/advert request mechanism
        // of this shape (#6143) → recorded no-op, like the MeshCore skips below.
        if (await isReticulumSource(ctx, sid)) {
          results.push({ skipped: true, reason: `${op} request is not supported on Reticulum` });
          continue;
        }
        const meshcore = await isMeshCoreSource(ctx, sid);
        // MeshCore has no position / nodeinfo-exchange request → skip as a no-op.
        if (meshcore && (op === 'position' || op === 'nodeinfo')) {
          results.push({ skipped: true, reason: `${op} request is not supported on MeshCore` });
          continue;
        }
        let target = '';
        if (op !== 'advert') {
          target = (await interpolateAsync(String(p.to ?? ''), ctx)).trim();
          if (!target) {
            // Fall back to the triggering node: pubkey for MeshCore, node # for Meshtastic.
            target = meshcore
              ? String(ctx.trigger.fields.from ?? '').trim()
              : (ctx.trigger.subjectNodeNum != null ? String(ctx.trigger.subjectNodeNum) : '');
          }
          if (!target) throw new Error(`action.requestData: no target node for "${op}"`);
        }
        await pushOrSkipMesh(results, ctx, sid, () => deps.requestData({ sourceId: sid, op, target, channel, telemetryType: op === 'telemetry' ? telemetryType : undefined, ...(advertMode ? { advertMode } : {}) }));
      }
      return results.length === 1 ? results[0] : results;
    }

    case 'action.tracePathSchedule': {
      // #5723: N MeshCore trace paths, each on its own interval. This runs on
      // every firing of the automation; only paths that are due (and inside
      // the source's hourly cap) are traced. The per-hop SNRs are stored by
      // the passive trace capture (#5722), not here.
      const sourceIds = Array.isArray(p.sourceIds) && p.sourceIds.length > 0
        ? (p.sourceIds as unknown[]).map(String)
        : (sourceId ? [sourceId] : []);
      if (sourceIds.length === 0) throw new Error('action.tracePathSchedule: pick a MeshCore source (this trigger has none)');
      const paths: TracePathEntry[] = [];
      for (const raw of Array.isArray(p.paths) ? p.paths : []) {
        const parsed = parseTracePathEntry(raw);
        if ('value' in parsed) paths.push(parsed.value);
      }
      const autoReturn = p.autoReturn === true || p.autoReturn === 'true';
      const results: unknown[] = [];
      for (const sid of sourceIds) {
        if (!(await isMeshCoreSource(ctx, sid))) {
          results.push({ sourceId: sid, skipped: true, reason: 'scheduled trace paths are MeshCore only' });
          continue;
        }
        for (const path of paths) {
          const pathKey = `${ctx.automationId ?? 'unsaved'}:${node.id}:${path.publicKey}`;
          // Gate BEFORE the dep, so a skipped path keeps its due slot.
          await pushOrSkipMesh(results, ctx, sid, () => deps.runScheduledTrace({ sourceId: sid, pathKey, path, autoReturn }));
        }
      }
      // Nothing was due on this tick: tell the engine this step was idle.
      if (results.length > 0 && results.every((r) => (r as { notDue?: unknown } | null)?.notDue === true)) {
        ctx.idleActions = (ctx.idleActions ?? 0) + 1;
      }
      return results;
    }

    case 'action.deviceReboot': {
      // Reboot the physical device (#3995). By default targets a SOURCE's local
      // node — so there's no nodeNum. `seconds` is the Meshtastic reboot delay
      // (default handled by the manager); MeshCore ignores it. Supports the same
      // multi-source select as sendMessage/requestData so a source-less schedule
      // trigger can pick which radio(s) to reboot.
      //
      // #4126: an optional `targetNodeNum` reboots a REMOTE node over the mesh via
      // the source's Meshtastic session-passkey admin mechanism. When set, it is
      // forwarded to the manager's remote-admin reboot; when blank/absent the
      // local-only path is unchanged.
      const secondsRaw = p.seconds != null ? Number(p.seconds) : undefined;
      const seconds = secondsRaw != null && Number.isFinite(secondsRaw) && secondsRaw >= 0
        ? Math.floor(secondsRaw) : undefined;
      const targetRaw = p.targetNodeNum != null && p.targetNodeNum !== '' ? Number(p.targetNodeNum) : undefined;
      const targetNodeNum = targetRaw != null && Number.isFinite(targetRaw) && targetRaw > 0
        ? Math.floor(targetRaw) : undefined;
      const sourceIds = Array.isArray(p.sourceIds) && p.sourceIds.length > 0
        ? (p.sourceIds as unknown[]).map(String)
        : [sourceId];
      const results: unknown[] = [];
      for (const sid of sourceIds) {
        // Reticulum has no device-reboot mechanism (#6143) → recorded no-op.
        if (await isReticulumSource(ctx, sid)) {
          results.push({ skipped: true, reason: 'device reboot is not supported on Reticulum' });
          continue;
        }
        // A remote-admin target rides the Meshtastic session-passkey mechanism,
        // which MeshCore sources don't have. In a mixed multi-source select,
        // skip those as a recorded no-op (matching tapback/nodeManage) instead
        // of hard-failing the whole action and starving later sources.
        if (targetNodeNum != null && await isMeshCoreSource(ctx, sid)) {
          results.push({ skipped: true, reason: 'remote-admin reboot is not supported on MeshCore' });
          continue;
        }
        // A local reboot is a command to our own radio and sends nothing on the
        // mesh; only a remote-admin reboot goes over the air, so only it is gated.
        if (targetNodeNum != null) {
          await pushOrSkipMesh(results, ctx, sid, () => deps.rebootDevice({ sourceId: sid, seconds, targetNodeNum }));
        } else {
          await pushOrSkipTxDisabled(results, () => deps.rebootDevice({ sourceId: sid, seconds, targetNodeNum }));
        }
      }
      return results.length === 1 ? results[0] : results;
    }

    case 'action.notify': {
      const title = await interpolateAsync(String(p.title ?? 'MeshMonitor automation'), ctx);
      const body = await interpolateAsync(String(p.body ?? ''), ctx);
      // Empty-send rule (#5636): a notification with neither a title nor a body
      // says nothing, so it is not dispatched. A title on its own still goes.
      if (title.trim().length === 0 && body.trim().length === 0) {
        return emptySendSkip('the notification title and body both rendered empty, so nothing was sent');
      }
      const type = typeof p.type === 'string' ? p.type : undefined;
      // `urls` is an optional newline/comma-separated list of Apprise service
      // URLs entered on the action. Interpolation is restricted to {{ var.* }} —
      // mesh-controlled {{ trigger.* }} must NOT be able to inject a target URL.
      const rawUrls = typeof p.urls === 'string' ? await interpolateAsync(p.urls, ctx, { varsOnly: true }) : '';
      const urls = rawUrls.split(/[\n,]/).map((u) => u.trim()).filter((u) => u.length > 0);
      return deps.notify({ sourceId, title, body, type, urls });
    }

    case 'action.setAutomationEnabled': {
      // Enable / disable / toggle an automation by id (#5445). Sends nothing on
      // the mesh — it is a DB write plus an engine reload, done by the deps.
      // Runtime is lenient on mode (unknown → 'set'); save-time validation is strict.
      const mode: AutomationEnableMode = p.mode === 'toggle' ? 'toggle' : 'set';
      const automationId = await str(ctx, p.automationId);
      if (!automationId) throw new Error('action.setAutomationEnabled: no automation id (it may have resolved to blank)');
      let enabled: boolean | undefined;
      if (mode === 'set') {
        const raw = await resolveOperand(ctx, p.enabled);
        enabled = parseAutomationEnabledFlag(raw);
        if (enabled === undefined) {
          throw new Error(`action.setAutomationEnabled: "enabled" must be true or false, got "${String(raw)}"`);
        }
      }
      if (!deps.setAutomationEnabled) throw new Error('action.setAutomationEnabled: not available here');
      const r = await deps.setAutomationEnabled({ automationId, mode, enabled });
      if (!r) throw new Error(`action.setAutomationEnabled: no automation with id "${automationId}"`);
      // An automation that just disabled itself stops here: its later actions
      // would run for a rule the user (or the rule) has switched off. This is
      // the one-shot pattern — fire once, then turn off.
      if (ctx.automationId && r.automationId === ctx.automationId && !r.enabled) {
        ctx.halt = { reason: 'this automation disabled itself, so its remaining actions were skipped' };
      }
      return { automationId: r.automationId, name: r.name, mode, enabled: r.enabled, previous: r.previous };
    }

    case 'action.setSourceForwardingEnabled': {
      // Message Forwarding master switch (#5537). Sends nothing on the mesh — a
      // per-source settings write. The source is a literal id (validation
      // rejects templates) that the save route permission-checked.
      const mode: AutomationEnableMode = p.mode === 'toggle' ? 'toggle' : 'set';
      const sourceId = typeof p.sourceId === 'string' ? p.sourceId.trim() : '';
      if (!sourceId) throw new Error('action.setSourceForwardingEnabled: no source');
      let enabled: boolean | undefined;
      if (mode === 'set') {
        const raw = await resolveOperand(ctx, p.enabled);
        enabled = parseAutomationEnabledFlag(raw);
        if (enabled === undefined) {
          throw new Error(`action.setSourceForwardingEnabled: "enabled" must be true or false, got "${String(raw)}"`);
        }
      }
      if (!deps.setSourceForwardingEnabled) throw new Error('action.setSourceForwardingEnabled: not available here');
      const r = await deps.setSourceForwardingEnabled({ sourceId, mode, enabled });
      if (!r) throw new Error(`action.setSourceForwardingEnabled: no source with id "${sourceId}"`);
      return { sourceId: r.sourceId, sourceName: r.sourceName, mode, enabled: r.enabled, previous: r.previous };
    }

    default:
      throw new Error(`unknown action type "${node.type}"`);
  }
}
