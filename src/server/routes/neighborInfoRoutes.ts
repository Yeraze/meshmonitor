import { Router, Request, Response } from 'express';
import { requirePermission } from '../auth/authMiddleware.js';
import { requireSourceId } from '../utils/requireSourceId.js';
import databaseService from '../../services/database.js';
import { logger } from '../../utils/logger.js';
import { loadSignFlipContext, getDisplayDbNodePosition } from '../services/signFlipCorrection.js';
import { getMaxNodeAgeHours } from '../services/nodeDisplaySettings.js';
import { filterNodesByChannelPermission } from '../utils/nodeEnhancer.js';
import { resolvePermittedSourceIds } from '../utils/permittedSources.js';
import { loadMqttConsentHiddenSet, dropNeighborEdgesNamingHiddenNodes } from '../utils/mqttConsentVisibility.js';

const router = Router();

/**
 * Channel gate for neighbor links (#6648, mirrors buildSourceNeighborInfo):
 * drop an edge when either endpoint is a known node the caller cannot view on
 * the map. An endpoint with no node row carries no name or position, so the
 * hex-id fallback edge stays.
 */
async function dropEdgesToInvisibleNodes<T extends { nodeNum: number; neighborNodeNum: number }>(
  rows: T[],
  user: Request['user'],
  sourceId: string,
): Promise<T[]> {
  if (rows.length === 0 || user?.isAdmin) return rows;
  const nums = [...new Set(rows.flatMap((r) => [Number(r.nodeNum), Number(r.neighborNodeNum)]))];
  const nodeMap = await databaseService.nodes.getNodesByNums(nums, sourceId);
  const known = Array.from(nodeMap.values());
  const visible = new Set(
    (await filterNodesByChannelPermission(known, user ?? null, sourceId)).map((n) => Number(n.nodeNum)),
  );
  const hidden = new Set(known.map((n) => Number(n.nodeNum)).filter((n) => !visible.has(n)));
  return rows.filter((r) => !hidden.has(Number(r.nodeNum)) && !hidden.has(Number(r.neighborNodeNum)));
}

/** Enriched, age-filtered neighbor links for ONE source. */
async function buildNeighborInfoForSource(req: Request, neighborInfoSourceId: string) {
  // #5156: an anonymous caller loses edges that touch a consent-hidden node.
  const neighborInfo = await dropEdgesToInvisibleNodes(
    dropNeighborEdgesNamingHiddenNodes(
      await databaseService.getLatestNeighborInfoPerNodeScopedAsync(neighborInfoSourceId),
      await loadMqttConsentHiddenSet(req.user, [neighborInfoSourceId]),
      neighborInfoSourceId,
    ),
    req.user,
    neighborInfoSourceId,
  );

  // `'maxNodeAge'` is not in VALID_SETTINGS_KEYS, so this always read null and
  // silently pinned the window at the hardcoded 24h fallback regardless of the
  // configured `maxNodeAgeHours` (#4412 Phase 2 bug 1). Now per-source.
  const maxNodeAgeHours = await getMaxNodeAgeHours(databaseService.settings, neighborInfoSourceId);
  // maxNodeAgeHours of 0 = "never / show all" (#4947, #5338): no cutoff.
  const cutoffTime = maxNodeAgeHours <= 0
    ? -Infinity
    : Math.floor(Date.now() / 1000) - maxNodeAgeHours * 60 * 60;

  const linkKeys = new Set(neighborInfo.map(ni => `${ni.nodeNum}-${ni.neighborNodeNum}`));
  // #5363: link endpoints at the same (sign-flip corrected) point as the marker.
  const signFlipCtx = await loadSignFlipContext(neighborInfoSourceId);

  return (await Promise.all(neighborInfo
    .map(async ni => {
      const node = await databaseService.nodes.getNode(ni.nodeNum, neighborInfoSourceId);
      const neighbor = await databaseService.nodes.getNode(ni.neighborNodeNum, neighborInfoSourceId);
      const nodePos = getDisplayDbNodePosition(node, signFlipCtx);
      const neighborPos = getDisplayDbNodePosition(neighbor, signFlipCtx);

      return {
        ...ni,
        nodeId: node?.nodeId || `!${ni.nodeNum.toString(16).padStart(8, '0')}`,
        nodeName: node?.longName || `Node !${ni.nodeNum.toString(16).padStart(8, '0')}`,
        neighborNodeId: neighbor?.nodeId || `!${ni.neighborNodeNum.toString(16).padStart(8, '0')}`,
        neighborName: neighbor?.longName || `Node !${ni.neighborNodeNum.toString(16).padStart(8, '0')}`,
        bidirectional: linkKeys.has(`${ni.neighborNodeNum}-${ni.nodeNum}`),
        nodeLatitude: nodePos.latitude,
        nodeLongitude: nodePos.longitude,
        neighborLatitude: neighborPos.latitude,
        neighborLongitude: neighborPos.longitude,
      };
    })))
    // Report-time freshness: show a neighbor edge only when its NeighborInfo
    // *report* falls within the window, matching the Map Analysis
    // "Neighbors" layer (which filters on the record `timestamp`). See the
    // longer note on GET /api/sources/:id/neighbor-info in sourceRoutes.ts.
    // Keying off the record timestamp keeps indirect-neighbor links whose
    // neighbor row has a null `lastHeard` (#3025/#2615).
    .filter(ni => Math.floor((ni.timestamp ?? 0) / 1000) >= cutoffTime);
}

// With `?sourceId=` the caller needs info:read AND nodes:read on that source.
// Without it the route spans only the sources where the caller holds both
// grants (#6648) — never "every source".
router.get(
  '/',
  requirePermission('info', 'read', { sourceIdFrom: 'query' }),
  requirePermission('nodes', 'read', { sourceIdFrom: 'query' }),
  async (req: Request, res: Response) => {
    try {
      const requested = (req as unknown as { scopedSourceId?: string }).scopedSourceId;
      let sourceIds: string[];
      if (requested) {
        sourceIds = [requested];
      } else {
        const allSources = await databaseService.sources.getAllSources();
        const [infoIds, nodeIds] = await Promise.all([
          resolvePermittedSourceIds(req, 'info', allSources),
          resolvePermittedSourceIds(req, 'nodes', allSources),
        ]);
        sourceIds = infoIds.filter((id) => nodeIds.includes(id));
      }

      const perSource = await Promise.all(sourceIds.map((id) => buildNeighborInfoForSource(req, id)));
      res.json(perSource.flat());
    } catch (error) {
      logger.error('Error fetching neighbor info:', error);
      res.status(500).json({ error: 'Failed to fetch neighbor info' });
    }
  },
);

router.get(
  '/:nodeNum',
  requireSourceId('query'),
  requirePermission('info', 'read', { sourceIdFrom: 'query' }),
  requirePermission('nodes', 'read', { sourceIdFrom: 'query' }),
  async (req: Request, res: Response) => {
    try {
      const nodeNum = parseInt(req.params.nodeNum);
      // sourceId presence validated by requireSourceId('query')
      const neighborSourceId = req.query.sourceId as string;
      // #5156: an anonymous caller loses edges that touch a consent-hidden node.
      const neighborInfo = await dropEdgesToInvisibleNodes(
        dropNeighborEdgesNamingHiddenNodes(
          await databaseService.getNeighborsForNodeAsync(nodeNum, neighborSourceId),
          await loadMqttConsentHiddenSet(req.user, [neighborSourceId]),
          neighborSourceId,
        ),
        req.user,
        neighborSourceId,
      );
      const signFlipCtx = await loadSignFlipContext(neighborSourceId); // #5363

      const enrichedNeighborInfo = await Promise.all(neighborInfo.map(async ni => {
        const neighbor = await databaseService.nodes.getNode(ni.neighborNodeNum, neighborSourceId);
        const neighborPos = getDisplayDbNodePosition(neighbor, signFlipCtx);

        return {
          ...ni,
          neighborNodeId: neighbor?.nodeId || `!${ni.neighborNodeNum.toString(16).padStart(8, '0')}`,
          neighborName: neighbor?.longName || `Node !${ni.neighborNodeNum.toString(16).padStart(8, '0')}`,
          neighborLatitude: neighborPos.latitude,
          neighborLongitude: neighborPos.longitude,
        };
      }));

      res.json(enrichedNeighborInfo);
    } catch (error) {
      logger.error('Error fetching neighbor info for node:', error);
      res.status(500).json({ error: 'Failed to fetch neighbor info for node' });
    }
  },
);

export default router;
