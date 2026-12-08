/**
 * MeshCore path links: undirected links between nodes learned passively from
 * the relay paths of received packets (`meshcore_path_links`). Stored data,
 * read-only, sends nothing. Data route: valid for any MeshCore source (a
 * MeshCore MQTT ingest source records path links too).
 */
import { Router, type Request, type Response } from 'express';
import { optionalAuth, requirePermission } from '../auth/authMiddleware.js';
import { logger } from '../../utils/logger.js';
import { ok, fail } from '../utils/apiResponse.js';
import databaseService from '../../services/database.js';
import { buildMeshCorePositionFilter } from '../utils/positionVisibility.js';

const router = Router({ mergeParams: true });

export const PATH_LINKS_DEFAULT_HOURS = 168;
export const PATH_LINKS_MAX_HOURS = 720;

/** `?maxAgeHours=`: default 168, clamped to 1–720. */
export function parseMaxAgeHours(raw: unknown): number {
  const n = Number(raw);
  if (raw === undefined || raw === '' || !Number.isFinite(n)) return PATH_LINKS_DEFAULT_HOURS;
  return Math.min(PATH_LINKS_MAX_HOURS, Math.max(1, Math.floor(n)));
}

// GET /api/sources/:id/meshcore/path-links?maxAgeHours=N
// `nodes:read` opens the route. A link is returned only when the viewer may
// see BOTH endpoints on the map (`buildMeshCorePositionFilter`: the node is
// known on this source, `nodes:viewOnMap`, private override rule).
router.get(
  '/path-links',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = String((req.params as { id?: string }).id ?? '');
      const hours = parseMaxAgeHours(req.query.maxAgeHours);
      const sinceMs = Date.now() - hours * 60 * 60 * 1000;
      const rows = await databaseService.meshcorePathLinks.getPathLinks(sourceId, { sinceMs });
      if (rows.length === 0) return ok(res, { items: [] });
      const visible = await buildMeshCorePositionFilter(req.user ?? null, [sourceId]);
      const items = rows
        .filter((r) => visible({ sourceId, publicKey: r.nodeA }) && visible({ sourceId, publicKey: r.nodeB }))
        .map((r) => ({
          nodeAPublicKey: r.nodeA,
          nodeBPublicKey: r.nodeB,
          observations: r.observations,
          firstSeenAt: r.firstSeenAt,
          lastSeenAt: r.lastSeenAt,
        }));
      return ok(res, { items });
    } catch (error) {
      logger.error('Error fetching MeshCore path links:', error);
      return fail(res, 500, 'INTERNAL_ERROR', 'Failed to fetch path links');
    }
  },
);

export default router;
