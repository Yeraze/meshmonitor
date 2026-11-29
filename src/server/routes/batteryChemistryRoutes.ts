/**
 * Battery chemistry per node (#6600).
 *
 *   GET /api/battery-chemistry          → { success, data: { [nodeId]: chemistry } }
 *   PUT /api/battery-chemistry/:nodeId  body { chemistry: BatteryChemistry | null }
 *
 * The table is global (see `src/db/schema/batteryChemistryOverrides.ts`), so
 * GET returns only rows for nodes the requester can see on a permitted source:
 * otherwise a user scoped to one source could learn node ids from another.
 * Writes take the global `settings:write` grant, like solar overrides and
 * asset flags.
 */
import { Router, Request, Response } from 'express';
import databaseService from '../../services/database.js';
import { ALL_SOURCES } from '../../db/repositories/index.js';
import { optionalAuth, requirePermission } from '../auth/authMiddleware.js';
import { logger } from '../../utils/logger.js';
import { ok, fail } from '../utils/apiResponse.js';
import { resolvePermittedSourceIds } from '../utils/permittedSources.js';
import { loadMeshCoreNodesBySource } from '../utils/positionVisibility.js';
import { batteryChemistryKey, isBatteryChemistry } from '../../utils/batteryChemistry.js';

const router = Router();
router.use(optionalAuth());

/** Lowercased telemetry ids of every node on `sourceIds` (Meshtastic + MeshCore). */
async function visibleNodeIds(sourceIds: string[]): Promise<Set<string>> {
  const permitted = new Set(sourceIds);
  const ids = new Set<string>();
  if (permitted.size === 0) return ids;
  const [mtNodes, mcBySource] = await Promise.all([
    databaseService.nodes.getAllNodes(ALL_SOURCES),
    loadMeshCoreNodesBySource(sourceIds),
  ]);
  for (const n of mtNodes as Array<{ sourceId?: unknown; nodeId?: unknown }>) {
    if (typeof n.sourceId === 'string' && permitted.has(n.sourceId) && typeof n.nodeId === 'string') {
      ids.add(n.nodeId.toLowerCase());
    }
  }
  for (const list of mcBySource.values()) {
    for (const n of list) if (typeof n.publicKey === 'string') ids.add(n.publicKey.toLowerCase());
  }
  return ids;
}

router.get('/', async (req: Request, res: Response) => {
  try {
    const all = await databaseService.batteryChemistryOverrides.getMapAsync();
    if (all.size === 0) return ok(res, {});
    const visible = await visibleNodeIds(await resolvePermittedSourceIds(req, 'nodes'));
    const data: Record<string, string> = {};
    for (const [nodeId, chemistry] of all) if (visible.has(nodeId)) data[nodeId] = chemistry;
    return ok(res, data);
  } catch (error) {
    logger.error('Error in GET /api/battery-chemistry:', error);
    return fail(res, 500, 'BATTERY_CHEMISTRY_FAILED', 'Failed to load battery chemistry');
  }
});

router.put('/:nodeId', requirePermission('settings', 'write'), async (req: Request, res: Response) => {
  const nodeId = batteryChemistryKey(String(req.params.nodeId));
  if (!nodeId) {
    return fail(res, 400, 'INVALID_NODE_ID', 'nodeId must be !xxxxxxxx or a 64-hex public key');
  }
  const chemistry = req.body?.chemistry;
  if (chemistry !== null && !isBatteryChemistry(chemistry)) {
    return fail(res, 400, 'INVALID_BATTERY_CHEMISTRY', 'chemistry must be a known chemistry or null');
  }
  try {
    if (chemistry === null) {
      await databaseService.batteryChemistryOverrides.clearAsync(nodeId);
    } else {
      await databaseService.batteryChemistryOverrides.setAsync(nodeId, chemistry, req.user?.username ?? null);
    }
    logger.info(`[BatteryChemistry] ${nodeId} → ${chemistry ?? 'default'}`);
    return ok(res, { nodeId, chemistry });
  } catch (error) {
    logger.error('Error in PUT /api/battery-chemistry:', error);
    return fail(res, 500, 'BATTERY_CHEMISTRY_FAILED', 'Failed to save battery chemistry');
  }
});

export default router;
