/**
 * Automation Engine API (#3653, §6).
 *
 * Global `automations` permission (read for GET, write for mutations). Graph
 * configs are validated by validateAutomationGraph before persisting. CRUD
 * mutations reload the running engine so changes take effect immediately.
 */
import { excludeLookupOnlySources } from '../utils/lookupOnlySources.js';
import { Router, Request, Response } from 'express';
import { requirePermission } from '../auth/authMiddleware.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import {
  validateAutomationGraph,
  ALL_NODE_TYPES,
  TRIGGER_TYPES,
  CONDITION_TYPES,
  ACTION_TYPES,
  FLOW_TYPES,
  VARIABLE_TYPES,
  VARIABLE_SCOPES,
  COLLAPSE_MODES,
  NUMERIC_OPS,
  forwardingToggleSourceIds,
  actionSourceGrants,
  type ActionSourceGrant,
  summarizeReadSelections,
  type SummarizeReadSelection,
  isStepOutputName,
} from '../../types/automation.js';
import { isForwardingEnabled } from '../services/forwardingStateService.js';
import { reloadAutomations, getAutomationEngine } from '../services/automation/automationEngineSingleton.js';
import { ok, fail } from '../utils/apiResponse.js';
import { simulateAutomation, type SimEventInput } from '../services/automation/automationSimulator.js';
import { createMeshNodeDataProvider } from '../services/automation/meshNodeData.js';
import { unifyChannels, sourceProtocol } from '../services/automation/channelUnify.js';
import { isMqttSourceType } from '../../db/repositories/sources.js';
import { estimateHomeFromNodeHistory } from '../services/automation/leftHomeFromHistory.js';

import { validateCron, cronMinGapMs } from '../utils/cronScheduler.js';
import { readScheduleWindow, scheduleMinIntervalMs, SCHEDULE_MIN_INTERVAL_MS, SCHEDULE_MIN_INTERVAL_MINUTES } from '../../types/scheduleWindow.js';
import { auditMeshcoreEvent, canAccessMeshcoreChannel } from './meshcoreRouteShared.js';
import { resolveMessageReadAccess } from '../utils/messageReadAccess.js';
import type { User } from '../../types/auth.js';

const router = Router();

const canRead = requirePermission('automations', 'read');
const canWrite = requirePermission('automations', 'write');

/** `nodeId -> senderName` for each send action that names one. */
function senderNamesInConfig(json: string | null | undefined): Map<string, string> {
  const out = new Map<string, string>();
  try {
    const g = JSON.parse(json || '{}') as { nodes?: Array<{ id?: string; type?: string; params?: Record<string, unknown> }> };
    for (const n of g.nodes ?? []) {
      const nm = n.type === 'action.sendMessage' ? n.params?.senderName : undefined;
      if (typeof nm === 'string' && nm.trim() !== '') out.set(String(n.id ?? ''), nm.trim());
    }
  } catch { /* an unparsable stored config has no names */ }
  return out;
}

/** Audit each send action whose sender name was added or changed (#6341 P4). */
function auditAutomationSenderNames(req: Request, automationId: string | number, next: string, prev?: string | null): void {
  const before = senderNamesInConfig(prev);
  for (const [nodeId, name] of senderNamesInConfig(next)) {
    if (before.get(nodeId) !== name) {
      auditMeshcoreEvent(req, 'meshcore_sender_name_automation_set', 'automation', {
        automationId, kind: 'automation', nodeId, senderName: name,
      });
    }
  }
}

/** Normalise a config (object or JSON string) → validated → JSON string. */
function validateConfig(raw: unknown): { ok: true; json: string; warnings: string[] } | { ok: false; errors: string[] } {
  let parsed: unknown = raw;
  if (typeof raw === 'string') {
    try { parsed = JSON.parse(raw); } catch { return { ok: false, errors: ['config is not valid JSON'] }; }
  }
  const result = validateAutomationGraph(parsed);
  if (!result.valid) return { ok: false, errors: result.errors };
  const cronErrors = scheduleCronErrors(result.graph);
  if (cronErrors.length > 0) return { ok: false, errors: cronErrors };
  return { ok: true, json: JSON.stringify(result.graph), warnings: result.warnings ?? [] };
}

/**
 * Minimum interval of a scheduled rule (#5515). One fire sends to every chosen
 * channel on every chosen source, so a cron that fires every minute is a
 * flood. Checked here, at save, because it needs the cron parser, which the
 * browser does not ship. A rule saved before the limit keeps running; it just
 * cannot be saved, imported or duplicated again without slowing down.
 *
 * A rule whose only actions are scheduled path traces (#5723) may tick each
 * minute: see scheduleMinIntervalMs.
 */
export function scheduleCronErrors(graph: { nodes: Array<{ id: string; type: string; params?: Record<string, unknown> }> } | undefined): string[] {
  const errors: string[] = [];
  const minMs = scheduleMinIntervalMs(graph?.nodes ?? []);
  for (const n of graph?.nodes ?? []) {
    if (n.type !== 'trigger.schedule') continue;
    const cron = typeof n.params?.cron === 'string' ? n.params.cron.trim() : '';
    if (!cron) continue; // an unset cron is never scheduled; the builder flags it
    const timezone = readScheduleWindow(n.params).timeZone ?? undefined;
    if (!validateCron(cron)) {
      errors.push(`trigger.schedule "${n.id}": "${cron}" is not a valid cron expression`);
      continue;
    }
    const gap = cronMinGapMs(cron, { timezone });
    if (gap !== null && gap < minMs) {
      const minimum = minMs === SCHEDULE_MIN_INTERVAL_MS
        ? `every ${SCHEDULE_MIN_INTERVAL_MINUTES} minutes`
        : `every ${Math.round(minMs / 1000)} s`;
      errors.push(
        `trigger.schedule "${n.id}": "${cron}" fires every ${Math.max(1, Math.round(gap / 1000))} s at its fastest; ` +
        `the minimum is ${minimum}`,
      );
    }
  }
  return errors;
}

/**
 * action.setSourceForwardingEnabled (#5537) switches a source's forwarding
 * on or off, but automations are global and run as the system. So the gate is
 * here, at save: the saving user must hold `automation` write on every source
 * the graph targets (the same grant PUT /api/sources/:id/forwarding/enabled
 * needs). Admins pass. Sends a 403 and returns false when any is missing.
 */
async function checkForwardingTogglePermission(req: Request, res: Response, configJson: string): Promise<boolean> {
  let ids: string[];
  try { ids = forwardingToggleSourceIds(JSON.parse(configJson)); } catch { ids = []; }
  if (ids.length === 0) return true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5537 matches the sibling handlers' (req as any).user; typed AuthenticatedRequest cleanup is out of scope
  const user = (req as any).user as { id: number; isAdmin?: boolean } | undefined;
  if (user?.isAdmin) return true;
  const denied: string[] = [];
  for (const id of ids) {
    const allowed = user ? await databaseService.checkPermissionAsync(user.id, 'automation', 'write', id) : false;
    if (!allowed) denied.push(id);
  }
  if (denied.length === 0) return true;
  fail(res, 403, 'FORWARDING_SOURCE_FORBIDDEN',
    'You need Automation write permission on every source this automation turns forwarding on or off',
    { sourceIds: denied });
  return false;
}

/**
 * The per-source gate for actions that act on a source (#6650): sendMessage,
 * tapback, requestData, tracePathSchedule, broadcastWaypoint, nodeManage and
 * deviceReboot, each needing the grant its manual route takes (see
 * actionSourceGrants for the mapping).
 * Automations run as the system, so the saving / running user must hold the
 * grant on every source the action can reach. An action that names no source
 * acts on the triggering event's source, which can be any source, so it needs
 * the grant on every configured source (a schedule fire has no source, so
 * such a step reaches none; see actionSourceGrants). Admins pass. Sends a 403
 * and returns false when any grant is missing.
 */
async function checkActionSourcePermissions(req: Request, res: Response, configJson: string): Promise<boolean> {
  let grants: ActionSourceGrant[];
  try { grants = actionSourceGrants(JSON.parse(configJson)); } catch { grants = []; }
  if (grants.length === 0) return true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6650 matches the sibling handlers' (req as any).user; typed AuthenticatedRequest cleanup is out of scope
  const user = (req as any).user as { id: number; isAdmin?: boolean } | undefined;
  if (user?.isAdmin) return true;
  let allSourceIds: string[] | null = null;
  const checked = new Map<string, boolean>();
  const denied: Array<{ nodeId: string; resource: string; sourceId: string }> = [];
  for (const g of grants) {
    let ids: string[];
    if (g.sourceIds === 'trigger') {
      // #6800: an automation never acts on a lookup-only MQTT source.
      allSourceIds ??= excludeLookupOnlySources(await databaseService.sources.getAllSources()).map((s) => s.id);
      ids = allSourceIds;
    } else {
      ids = g.sourceIds;
    }
    for (const sid of ids) {
      const key = `${g.resource}\u0000${sid}`;
      let allowed = checked.get(key);
      if (allowed === undefined) {
        allowed = user ? await databaseService.checkPermissionAsync(user.id, g.resource, 'write', sid) : false;
        checked.set(key, allowed);
      }
      if (!allowed) denied.push({ nodeId: g.nodeId, resource: g.resource, sourceId: sid });
    }
  }
  if (denied.length === 0) return true;
  fail(res, 403, 'ACTION_SOURCE_FORBIDDEN',
    'You need the matching write permission on every source this automation acts on. ' +
    'A step with no target source acts on whichever source triggered it, so it needs the permission on every source.',
    { denied });
  return false;
}

/**
 * The read gate for action.aiSummarize (follow-up to #6650). The step reads
 * channel messages and hands the text to later steps (Notify, Send a message),
 * so the saving / running user must be able to read every channel it can
 * summarize, by the rule the message views use: Meshtastic-family sources
 * need `channel_0:read` plus `channel_N:read` (resolveMessageReadAccess);
 * MeshCore needs `channel_N:read` or `messages:read` (canAccessMeshcoreChannel).
 *
 * Channels are picked by name and matched to slots at run time. A name that
 * matches slots on a source now needs read on each of them (disabled slots
 * included, since enabling one makes it match). A name that matches nothing,
 * or a source that does not exist, could match any slot later, so it needs
 * read on every slot: 0-7, plus `messages:read` on MeshCore, whose slots run
 * past 7. The step reads channel slots only, never DMs or Channel Database
 * (virtual) channels. Reticulum has no channels. Admins pass. Sends a 403 and
 * returns false when any read is missing.
 */
async function checkSummarizeReadPermissions(req: Request, res: Response, configJson: string): Promise<boolean> {
  let selections: SummarizeReadSelection[];
  try { selections = summarizeReadSelections(JSON.parse(configJson)); } catch { selections = []; }
  if (selections.length === 0) return true;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- matches the sibling handlers' (req as any).user; typed AuthenticatedRequest cleanup is out of scope
  const user = (req as any).user as User | undefined;
  if (user?.isAdmin) return true;
  const denied: Array<{ nodeId: string; sourceId: string; channel: number | 'any' }> = [];
  const perSource = new Map<string, { proto: string | null; channels: Array<{ id: number; name: string }>; canRead: (slot: number) => Promise<boolean> }>();
  const loadSource = async (sid: string) => {
    const cached = perSource.get(sid);
    if (cached) return cached;
    const src = await databaseService.sources.getSource(sid);
    // Same rule as actionExecutor: an MQTT source carries Meshtastic channels,
    // so a `meshtastic` selection reads it and needs its channel read.
    const proto = src ? (isMqttSourceType(src.type) ? 'meshtastic' : sourceProtocol(src.type)) : null;
    const channels = src ? (await databaseService.channels.getAllChannels(sid)).map((c) => ({ id: Number(c.id), name: String(c.name ?? '') })) : [];
    let canRead: (slot: number) => Promise<boolean>;
    if (!user) {
      canRead = async () => false;
    } else if (proto === 'meshcore') {
      canRead = (slot) => canAccessMeshcoreChannel(user.id, slot, 'read', sid);
    } else {
      const access = await resolveMessageReadAccess(user, sid);
      canRead = async (slot) => access.canReadChannel(slot);
    }
    const entry = { proto, channels, canRead };
    perSource.set(sid, entry);
    return entry;
  };
  for (const sel of selections) {
    for (const sid of sel.sourceIds) {
      const src = await loadSource(sid);
      if (src.proto === 'reticulum') continue; // no channels, so the step reads nothing here
      const slots = new Set<number>();
      let unresolved = false;
      for (const ch of sel.channels) {
        // Same skip as actionExecutor: a selection tagged for another protocol never matches.
        if (ch.protocol && src.proto && ch.protocol !== src.proto) continue;
        const matches = src.channels.filter((c) => c.name.toLowerCase() === ch.name.toLowerCase());
        if (matches.length === 0) unresolved = true;
        for (const m of matches) slots.add(m.id);
      }
      if (unresolved) {
        for (let n = 0; n <= 7; n++) slots.add(n);
        // Higher MeshCore slots are covered only by messages:read (channelResourceFor).
        if (src.proto === 'meshcore') slots.add(8);
      }
      let missing = false;
      for (const slot of [...slots].sort((a, b) => a - b)) {
        if (!(await src.canRead(slot))) {
          missing = true;
          if (!unresolved) denied.push({ nodeId: sel.nodeId, sourceId: sid, channel: slot });
        }
      }
      if (unresolved && missing) denied.push({ nodeId: sel.nodeId, sourceId: sid, channel: 'any' });
    }
  }
  if (denied.length === 0) return true;
  fail(res, 403, 'SUMMARIZE_CHANNEL_FORBIDDEN',
    'You need read permission on every channel this automation summarizes. ' +
    'A channel name that does not exist on a source yet could match any channel there, so it needs read on every channel of that source.',
    { denied });
  return false;
}

/** Every per-source gate a save, enable or run-now applies (#6071, #6650). */
async function checkSourceGates(req: Request, res: Response, configJson: string): Promise<boolean> {
  if (!(await checkForwardingTogglePermission(req, res, configJson))) return false;
  if (!(await checkActionSourcePermissions(req, res, configJson))) return false;
  return checkSummarizeReadPermissions(req, res, configJson);
}

// ─── catalog (for the builder) ───────────────────────────────────────────────

router.get('/catalog', canRead, (_req: Request, res: Response) => {
  res.json({
    nodeTypes: ALL_NODE_TYPES,
    triggers: TRIGGER_TYPES,
    conditions: CONDITION_TYPES,
    actions: ACTION_TYPES,
    flow: FLOW_TYPES,
    collapseModes: COLLAPSE_MODES,
    numericOps: NUMERIC_OPS,
    variableTypes: VARIABLE_TYPES,
    variableScopes: VARIABLE_SCOPES,
  });
});

// ─── unified channels (for the Send-a-message picker) ────────────────────────

/**
 * Channels across all enabled, sendable (non-MQTT) sources, unified by name +
 * key fingerprint. The raw PSK is never returned — only a one-way fingerprint
 * the builder stores so the engine can resolve each source's local slot.
 */
router.get('/channels', canRead, async (_req: Request, res: Response) => {
  try {
    const sources = (await databaseService.sources.getAllSources())
      .filter((s) => s.enabled && !String(s.type).startsWith('mqtt'));
    const perSource = await Promise.all(sources.map(async (s) => ({
      sourceId: s.id,
      sourceName: s.name,
      protocol: sourceProtocol(s.type),
      channels: (await databaseService.channels.getAllChannels(s.id)).map((c) => ({ id: c.id, name: c.name, psk: c.psk, role: c.role })),
    })));
    res.json(unifyChannels(perSource));
  } catch (error) {
    logger.error('Error listing unified automation channels:', error);
    res.status(500).json({ error: 'Failed to list channels' });
  }
});

// ─── MeshCore regions (for the Send-a-message scope picker) ──────────────────

/**
 * Global saved-region catalog (#3833). The Automations UI is source-less, so it
 * uses the global catalog (regions are source-independent — a scope is just a
 * transport code derived from a name). Returns names only for the dropdown.
 */
router.get('/regions', canRead, async (_req: Request, res: Response) => {
  try {
    const regions = await databaseService.savedRegions.getAllAsync();
    res.json({ regions: regions.map((r) => ({ name: r.name })) });
  } catch (error) {
    logger.error('Error listing automation regions:', error);
    res.status(500).json({ error: 'Failed to list regions' });
  }
});

// ─── variables ───────────────────────────────────────────────────────────────

router.get('/variables', canRead, async (_req: Request, res: Response) => {
  try {
    res.json(await databaseService.automationVariables.listVariables());
  } catch (error) {
    logger.error('Error listing automation variables:', error);
    res.status(500).json({ error: 'Failed to list variables' });
  }
});

router.post('/variables', canWrite, async (req: Request, res: Response) => {
  try {
    const { name, description, type, scope, readonly, config } = req.body ?? {};
    if (!name || !type || !scope) {
      return res.status(400).json({ error: 'name, type and scope are required' });
    }
    // Names must be dot-free identifiers so `{{ var.name.a.b }}` can split the
    // variable name from the nested JSON path unambiguously.
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(String(name))) {
      return res.status(400).json({ error: 'name must be a letters/digits/underscore identifier (no dots or spaces)' });
    }
    if (!VARIABLE_TYPES.includes(type) || !VARIABLE_SCOPES.includes(scope)) {
      return res.status(400).json({ error: 'invalid type or scope' });
    }
    const created = await databaseService.automationVariables.createVariable({
      name, description, type, scope, readonly: !!readonly,
      config: typeof config === 'string' ? config : JSON.stringify(config ?? {}),
    });
    res.status(201).json(created);
  } catch (error: any) {
    // Unique-violation text differs per backend: SQLite "UNIQUE constraint failed",
    // PostgreSQL "duplicate key value violates unique constraint", MySQL "Duplicate entry".
    const emsg = String(error?.message).toLowerCase();
    if (emsg.includes('unique') || emsg.includes('duplicate')) {
      return res.status(409).json({ error: 'a variable with that name already exists' });
    }
    logger.error('Error creating automation variable:', error);
    res.status(500).json({ error: 'Failed to create variable' });
  }
});

router.put('/variables/:id', canWrite, async (req: Request, res: Response) => {
  try {
    const { config, ...rest } = req.body ?? {};
    const patch: Record<string, unknown> = { ...rest };
    if (config !== undefined) patch.config = typeof config === 'string' ? config : JSON.stringify(config);
    const updated = await databaseService.automationVariables.updateVariable(req.params.id, patch);
    if (!updated) return res.status(404).json({ error: 'variable not found' });
    res.json(updated);
  } catch (error) {
    logger.error('Error updating automation variable:', error);
    res.status(500).json({ error: 'Failed to update variable' });
  }
});

router.delete('/variables/:id', canWrite, async (req: Request, res: Response) => {
  try {
    const ok = await databaseService.automationVariables.deleteVariable(req.params.id);
    if (!ok) return res.status(404).json({ error: 'variable not found' });
    res.json({ success: true });
  } catch (error) {
    logger.error('Error deleting automation variable:', error);
    res.status(500).json({ error: 'Failed to delete variable' });
  }
});

// ─── test / dry-run (in-app "Test", also the system-test substrate) ──────────

/**
 * Dry-run a graph against a synthetic event and return the full trace. No mesh
 * IO, no Apprise dispatch, no variable persistence, no run-log row. Gated on
 * `automations:write` (same as editing). Used by the builder's Test panel.
 */
/**
 * The Test panel's sample script outputs (#5636): `{ <outputName>: <text> }`.
 * Keeps string values only and cuts each at the script runner's own 1 MiB
 * stdout cap, so a dry run cannot be fed more than a real script could print.
 */
function sampleStepOutputs(raw: unknown): Record<string, string> | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  // Only well-formed run-output names are kept, and the object is built from
  // entries, so a request key such as `__proto__` never becomes a property write.
  const entries: Array<[string, string]> = [];
  for (const [name, text] of Object.entries(raw as Record<string, unknown>)) {
    if (isStepOutputName(name) && typeof text === 'string') entries.push([name, text.slice(0, 1024 * 1024)]);
  }
  return Object.fromEntries(entries);
}

async function runSimulation(req: Request, res: Response, configRaw: unknown, automationId?: string): Promise<Response | void> {
  const v = validateConfig(configRaw);
  if (!v.ok) return res.status(400).json({ error: 'invalid automation config', details: v.errors });
  const event = (req.body ?? {}).event;
  if (!event || typeof event !== 'object' || typeof event.kind !== 'string') {
    return res.status(400).json({ error: 'event.kind is required' });
  }
  if (!databaseService.automationVariablesRepo) {
    return res.status(503).json({ error: 'automation engine not ready' });
  }
  const { node, telemetry, variables } = req.body ?? {};
  const result = await simulateAutomation({
    graph: JSON.parse(v.json),
    event: event as SimEventInput,
    node, telemetry, variables,
    // #5636: sample stdout per named "Run a script" step. Text only.
    stepOutputs: sampleStepOutputs((req.body ?? {}).stepOutputs),
    varsRepo: databaseService.automationVariablesRepo,
    liveData: createMeshNodeDataProvider(),
    automationId,
    // Read-only: lets a dry run of action.setAutomationEnabled report an unknown
    // id and the target's current state without changing it (#5445).
    lookupAutomation: (id) => databaseService.automations.getAutomation(id),
    // Read-only: the forwarding switch's current state for a dry run of
    // action.setSourceForwardingEnabled (#5537), without changing it.
    lookupSourceForwarding: async (sourceId) => {
      const source = await databaseService.sources.getSource(sourceId);
      if (!source) return null;
      return { id: source.id, name: source.name, enabled: await isForwardingEnabled(sourceId) };
    },
  });
  return res.json(result);
}

router.post('/test', canWrite, async (req: Request, res: Response) => {
  try {
    await runSimulation(req, res, (req.body ?? {}).config);
  } catch (error) {
    logger.error('Error simulating automation:', error);
    res.status(500).json({ error: 'Failed to simulate automation' });
  }
});

router.post('/:id/test', canWrite, async (req: Request, res: Response) => {
  try {
    const a = await databaseService.automations.getAutomation(req.params.id);
    if (!a) return res.status(404).json({ error: 'automation not found' });
    await runSimulation(req, res, a.config, a.id);
  } catch (error) {
    logger.error('Error simulating automation:', error);
    res.status(500).json({ error: 'Failed to simulate automation' });
  }
});

// ─── automations ─────────────────────────────────────────────────────────────

router.get('/', canRead, async (_req: Request, res: Response) => {
  try {
    res.json(await databaseService.automations.listAutomations());
  } catch (error) {
    logger.error('Error listing automations:', error);
    res.status(500).json({ error: 'Failed to list automations' });
  }
});

router.get('/:id', canRead, async (req: Request, res: Response) => {
  try {
    const a = await databaseService.automations.getAutomation(req.params.id);
    if (!a) return res.status(404).json({ error: 'automation not found' });
    res.json(a);
  } catch (error) {
    logger.error('Error fetching automation:', error);
    res.status(500).json({ error: 'Failed to fetch automation' });
  }
});

router.get('/:id/runs', canRead, async (req: Request, res: Response) => {
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const runs = await databaseService.automations.listRuns(req.params.id, limit);
    // #6650 (N37): a run's trigger event and state carry the event's fields,
    // message text included. Automations are global, but a run fired by one
    // source's event is that source's data: a non-admin sees those fields only
    // with `messages` read on the source.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #6650 matches the sibling handlers' (req as any).user
    const user = (req as any).user as { id: number; isAdmin?: boolean } | undefined;
    if (user?.isAdmin) return res.json(runs);
    const readable = new Map<string, boolean>();
    for (const r of runs) {
      if (r.sourceId && !readable.has(r.sourceId)) {
        readable.set(r.sourceId, user ? await databaseService.checkPermissionAsync(user.id, 'messages', 'read', r.sourceId) : false);
      }
    }
    res.json(runs.map((r) => (r.sourceId && !readable.get(r.sourceId)
      ? { ...r, triggerEvent: null, state: null, redacted: true }
      : r)));
  } catch (error) {
    logger.error('Error fetching automation runs:', error);
    res.status(500).json({ error: 'Failed to fetch runs' });
  }
});

router.get('/:id/export', canRead, async (req: Request, res: Response) => {
  try {
    const a = await databaseService.automations.getAutomation(req.params.id);
    if (!a) return res.status(404).json({ error: 'automation not found' });
    res.json({ name: a.name, description: a.description, config: JSON.parse(a.config) });
  } catch (error) {
    logger.error('Error exporting automation:', error);
    res.status(500).json({ error: 'Failed to export automation' });
  }
});

router.post('/', canWrite, async (req: Request, res: Response) => {
  try {
    const { name, description, enabled, config } = req.body ?? {};
    if (!name) return res.status(400).json({ error: 'name is required' });
    const v = validateConfig(config);
    if (!v.ok) return res.status(400).json({ error: 'invalid automation config', details: v.errors });
    if (!(await checkSourceGates(req, res, v.json))) return;
    const created = await databaseService.automations.createAutomation({
      name, description, enabled: !!enabled, config: v.json,
      createdByUserId: (req as any).user?.id ?? null,
    });
    auditAutomationSenderNames(req, created.id, v.json);
    await reloadAutomations();
    // #5697: non-blocking findings (an empty message, …) ride along so API and
    // import callers see what the builder shows.
    res.status(201).json(v.warnings.length > 0 ? { ...created, warnings: v.warnings } : created);
  } catch (error) {
    logger.error('Error creating automation:', error);
    res.status(500).json({ error: 'Failed to create automation' });
  }
});

router.post('/:id/duplicate', canWrite, async (req: Request, res: Response) => {
  try {
    const source = await databaseService.automations.getAutomation(req.params.id);
    if (!source) return fail(res, 404, 'AUTOMATION_NOT_FOUND', 'automation not found');
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (rawName.length > 200) {
      return fail(res, 400, 'INVALID_NAME', 'name must be 200 characters or fewer');
    }
    const name = rawName.length > 0 ? rawName : `${source.name} (copy)`;
    if (!(await checkSourceGates(req, res, source.config))) return;
    // A copy is a new rule, so it must meet the schedule minimum (#5515) even
    // when the original predates it.
    let sourceGraph: Parameters<typeof scheduleCronErrors>[0];
    try { sourceGraph = JSON.parse(source.config); } catch { sourceGraph = undefined; }
    const cronErrors = scheduleCronErrors(sourceGraph);
    if (cronErrors.length > 0) return fail(res, 400, 'SCHEDULE_TOO_FREQUENT', cronErrors.join('; '));
    // Duplicates land DISABLED so the user reviews before flipping them on
    // (mirrors the /import path). Uniqueness on `name` is not enforced by the
    // table, matching the plain POST / handler, so no collision check here.
    const created = await databaseService.automations.createAutomation({
      name,
      description: source.description,
      enabled: false,
      config: source.config,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- #5024 matches the sibling create/import handlers; a typed AuthenticatedRequest cleanup is out of scope for this PR
      createdByUserId: (req as any).user?.id ?? null,
    });
    // The clone is disabled, so the running engine has nothing to pick up, but
    // reload so a follow-up enable via the toggle sees the new row without a
    // separate refresh cycle.
    await reloadAutomations();
    res.status(201).json(created);
  } catch (error) {
    logger.error('Error duplicating automation:', error);
    return fail(res, 500, 'INTERNAL_ERROR', 'Failed to duplicate automation');
  }
});

router.post('/import', canWrite, async (req: Request, res: Response) => {
  try {
    const { name, description, config } = req.body ?? {};
    if (!name) return res.status(400).json({ error: 'name is required' });
    const v = validateConfig(config);
    if (!v.ok) return res.status(400).json({ error: 'invalid automation config', details: v.errors });
    if (!(await checkSourceGates(req, res, v.json))) return;
    // Imported automations land DISABLED for review.
    const created = await databaseService.automations.createAutomation({
      name, description, enabled: false, config: v.json,
      createdByUserId: (req as any).user?.id ?? null,
    });
    auditAutomationSenderNames(req, created.id, v.json);
    res.status(201).json(v.warnings.length > 0 ? { ...created, warnings: v.warnings } : created);
  } catch (error) {
    logger.error('Error importing automation:', error);
    res.status(500).json({ error: 'Failed to import automation' });
  }
});

router.put('/:id', canWrite, async (req: Request, res: Response) => {
  try {
    const { name, description, enabled, config } = req.body ?? {};
    const patch: Record<string, unknown> = {};
    if (name !== undefined) patch.name = name;
    if (description !== undefined) patch.description = description;
    if (enabled !== undefined) patch.enabled = !!enabled;
    let warnings: string[] = [];
    let prevConfig: string | undefined;
    if (config !== undefined) {
      const v = validateConfig(config);
      if (!v.ok) return res.status(400).json({ error: 'invalid automation config', details: v.errors });
      if (!(await checkSourceGates(req, res, v.json))) return;
      patch.config = v.json;
      warnings = v.warnings;
      prevConfig = (await databaseService.automations.getAutomation(req.params.id))?.config;
    } else if (patch.enabled === true) {
      // Enabling without supplying a new config arms the stored graph's
      // scheduler, so gate against the stored config (#6096) — the same path
      // the dedicated /enable handler guards. (A new config above is already
      // gated; when the row is absent the gate is skipped and the update below
      // 404s.)
      const existing = await databaseService.automations.getAutomation(req.params.id);
      if (existing && !(await checkSourceGates(req, res, existing.config))) return;
    }
    const updated = await databaseService.automations.updateAutomation(req.params.id, patch);
    if (!updated) return res.status(404).json({ error: 'automation not found' });
    if (typeof patch.config === 'string') auditAutomationSenderNames(req, req.params.id, patch.config, prevConfig);
    await reloadAutomations();
    res.json(warnings.length > 0 ? { ...updated, warnings } : updated);
  } catch (error) {
    logger.error('Error updating automation:', error);
    res.status(500).json({ error: 'Failed to update automation' });
  }
});

router.post('/:id/enable', canWrite, async (req: Request, res: Response) => {
  try {
    // Enabling arms the scheduler: a forwarding-toggle automation will later
    // fire on its own against the sources its graph targets. So re-apply the
    // per-source gate the save/run-now paths enforce (#6071/#6096). A user with
    // only the global `automations:write` grant must not activate a
    // forwarding-toggle rule someone else authored against a source they lack
    // per-source `automation` write on — otherwise /enable is a way around the
    // save-time check. Mirrors the run-now handler's stored-config check; when
    // the row is absent the gate is skipped and setEnabled is a harmless no-op.
    const auto = await databaseService.automations.getAutomation(req.params.id);
    if (auto && !(await checkSourceGates(req, res, auto.config))) return;
    await databaseService.automations.setEnabled(req.params.id, true);
    await reloadAutomations();
    res.json({ success: true });
  } catch (error) {
    logger.error('Error enabling automation:', error);
    res.status(500).json({ error: 'Failed to enable automation' });
  }
});

router.post('/:id/disable', canWrite, async (req: Request, res: Response) => {
  try {
    await databaseService.automations.setEnabled(req.params.id, false);
    await reloadAutomations();
    res.json({ success: true });
  } catch (error) {
    logger.error('Error disabling automation:', error);
    res.status(500).json({ error: 'Failed to disable automation' });
  }
});

/**
 * Reset left-home anchors for a `trigger.leftHome` automation: delete stored
 * homes and re-seed each watched node from position-history inliers (median
 * cluster). Clears in-memory alarmed state so the rule can fire again.
 */
router.post('/:id/reset-homes', canWrite, async (req: Request, res: Response) => {
  try {
    const auto = await databaseService.automations.getAutomation(req.params.id);
    if (!auto) return res.status(404).json({ error: 'automation not found' });

    let graph: ReturnType<typeof validateAutomationGraph>['graph'];
    try {
      const parsed = JSON.parse(auto.config);
      const v = validateAutomationGraph(parsed);
      if (!v.valid || !v.graph) {
        return res.status(400).json({ error: 'invalid automation config', details: v.errors });
      }
      graph = v.graph;
    } catch {
      return res.status(400).json({ error: 'automation config is not valid JSON' });
    }

    const trigger = graph!.nodes.find((n) => n.type === 'trigger.leftHome');
    if (!trigger) {
      return res.status(400).json({ error: 'automation is not a left-home trigger' });
    }
    const params = (trigger.params ?? {}) as Record<string, unknown>;
    const nodeNums = Array.isArray(params.nodeNums)
      ? (params.nodeNums as unknown[]).map(Number).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    if (nodeNums.length === 0) {
      return res.status(400).json({ error: 'no watched nodes configured' });
    }
    const thresholdMeters = Number(params.thresholdMeters ?? 300);
    const thr = Number.isFinite(thresholdMeters) && thresholdMeters > 0 ? thresholdMeters : 300;

    const repo = databaseService.automationHomeAnchorsRepo;
    if (!repo) return res.status(503).json({ error: 'home anchors store not available' });

    const results: Array<{
      nodeNum: number;
      seeded: boolean;
      latitude?: number;
      longitude?: number;
      sampleCount?: number;
      inlierCount?: number;
    }> = [];

    for (const nodeNum of nodeNums) {
      await repo.deleteAnchor(auto.id, nodeNum);
      const est = await estimateHomeFromNodeHistory(nodeNum, thr);
      if (est) {
        await repo.upsertAnchor(auto.id, nodeNum, est.latitude, est.longitude, Date.now());
        results.push({
          nodeNum,
          seeded: true,
          latitude: est.latitude,
          longitude: est.longitude,
          sampleCount: est.sampleCount,
          inlierCount: est.inlierCount,
        });
      } else {
        results.push({ nodeNum, seeded: false });
      }
    }

    getAutomationEngine()?.clearLeftHomeRuntimeState(auto.id);
    await reloadAutomations();

    res.json({
      success: true,
      thresholdMeters: thr,
      reset: nodeNums.length,
      seeded: results.filter((r) => r.seeded).length,
      results,
    });
  } catch (error) {
    logger.error('Error resetting left-home anchors:', error);
    res.status(500).json({ error: 'Failed to reset homes' });
  }
});

/**
 * Manually fire an automation's actions FOR REAL right now (#4827, "Run Now"),
 * bypassing its trigger schedule. Distinct from `/:id/test`, which is a safe
 * dry-run: this dispatches live actions (mesh sends, reboots, notifications).
 * Gated on `automations:write` — a real execution is at least as privileged as
 * editing the rule. Routes through the engine's real dispatch path, so the
 * per-automation cooldown, rate-limit and self-origin guards all still apply and
 * the cron cadence is left untouched.
 *
 * No extendRequestTimeout here: an automation's action list is unbounded, so
 * there is no sane worst-case to extend to. This route relies on the global
 * respondOnSocketTimeout() 504 safety net (requestTimeout.ts) instead — the
 * handler keeps running to completion even after the client gets its 504.
 */
router.post('/:id/run-now', canWrite, async (req: Request, res: Response) => {
  try {
    const engine = getAutomationEngine();
    if (!engine) return fail(res, 503, 'ENGINE_NOT_READY', 'automation engine not started');
    // Run-now dispatches LIVE actions, so re-apply the per-source gate that the
    // save paths (create/update/import/duplicate) enforce (#6071). A user with
    // only the global `automations:write` grant must not be able to fire a
    // forwarding-toggle automation against a source they lack per-source
    // `automation` write on — otherwise run-now is a way around the save-time
    // check for a rule someone else authored. Mirrors the duplicate handler's
    // stored-config check. When the row is absent the gate is skipped and the
    // engine reports `not_found` below.
    const auto = await databaseService.automations.getAutomation(req.params.id);
    if (auto && !(await checkSourceGates(req, res, auto.config))) return;
    const result = await engine.runNow(req.params.id);
    if (result.reason === 'not_found') return fail(res, 404, 'AUTOMATION_NOT_FOUND', 'automation not found');
    if (result.reason === 'invalid') return fail(res, 400, 'INVALID_AUTOMATION', 'automation config is invalid');
    // cooldown / rate-limit suppression is a legitimate outcome (the guard did its
    // job) — return 200 with the verdict so the UI can explain why it did not fire.
    return ok(res, result);
  } catch (error) {
    logger.error('Error running automation now:', error);
    return fail(res, 500, 'RUN_NOW_FAILED', 'Failed to run automation');
  }
});

router.delete('/:id', canWrite, async (req: Request, res: Response) => {
  try {
    const ok = await databaseService.automations.deleteAutomation(req.params.id);
    if (!ok) return res.status(404).json({ error: 'automation not found' });
    // Drop any left-home anchors owned by this automation.
    try {
      await databaseService.automationHomeAnchorsRepo?.deleteByAutomation(req.params.id);
    } catch (e) {
      logger.warn(`Failed to clean home anchors for automation ${req.params.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    // Drop its stored cooldown / rate-limit state. (If this fails, or a fire
    // queued just before the delete lands after it, the engine's load() removes
    // rows whose automation no longer exists.)
    try {
      await databaseService.automationFireStateRepo?.deleteByAutomation(req.params.id);
    } catch (e) {
      logger.warn(`Failed to clean fire state for automation ${req.params.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
    await reloadAutomations();
    res.json({ success: true });
  } catch (error) {
    logger.error('Error deleting automation:', error);
    res.status(500).json({ error: 'Failed to delete automation' });
  }
});

export default router;
