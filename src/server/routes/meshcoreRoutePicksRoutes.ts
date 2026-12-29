/**
 * GET /api/sources/:id/meshcore/route-picks?hops=a3,7f&receiver=1&sender=<key> (#6991)
 *
 * Which repeater each hop of a received route most likely names, when several
 * share its hash. Read-only; sends nothing.
 *
 * `receiver=1` says the route ends at this source's own radio (a flood packet
 * it heard). `sender` is the sender's full key, when known.
 *
 * Response data: `{ hops: [{ publicKey, confidence, alternatives }] }`, one
 * per requested hop. It holds keys only: the client names them from the
 * contacts it may already see.
 *
 * Gate: `nodes:read`. A position or a link counts only when the viewer may see
 * its nodes on the map, so a pick cannot hint at a hidden position.
 */
import { Router, type Request, type Response } from 'express';
import { optionalAuth, requirePermission } from '../auth/authMiddleware.js';
import { ok, fail } from '../utils/apiResponse.js';
import { logger } from '../../utils/logger.js';
import databaseService from '../../services/database.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isMeshCoreManager } from '../sourceManagerTypes.js';
import { buildMeshCorePositionFilter } from '../utils/positionVisibility.js';
import { nodePosition } from '../services/meshcoreHopCandidates.js';
import { getRouteLinks, pickRouteHops } from '../services/meshcoreRouteEvidence.js';

const router = Router({ mergeParams: true });
const MAX_HOPS = 64;

router.get(
  '/route-picks',
  optionalAuth(),
  requirePermission('nodes', 'read', { sourceIdFrom: 'params.id' }),
  async (req: Request, res: Response) => {
    try {
      const sourceId = String((req.params as { id?: string }).id ?? '');
      const hops = String(req.query.hops ?? '').toLowerCase().split(',').filter(Boolean);
      if (hops.length === 0 || hops.length > MAX_HOPS || hops.some((h) => !/^(?:[0-9a-f]{2}){1,3}$/.test(h))) {
        return fail(res, 400, 'INVALID_HOPS', `hops must be 1-${MAX_HOPS} comma-separated path hashes`);
      }
      const [nodes, links, visible] = await Promise.all([
        databaseService.meshcore.getNodesBySource(sourceId),
        getRouteLinks(sourceId),
        buildMeshCorePositionFilter(req.user ?? null, [sourceId]),
      ]);
      const mayPlace = (publicKey: string) => visible({ sourceId, publicKey });
      const manager = sourceManagerRegistry.getManager(sourceId);
      const receiverKey = req.query.receiver === '1' && manager && isMeshCoreManager(manager)
        ? manager.getLocalTelemetryNodeId()
        : null;
      const picks = pickRouteHops({
        hops,
        contacts: nodes.map((n) => ({
          publicKey: n.publicKey,
          name: n.name ?? undefined,
          advType: n.advType ?? undefined,
          lastSeen: n.lastHeard ?? undefined,
          ...(mayPlace(n.publicKey) ? nodePosition(n) : null),
        })),
        links: new Map([...links].filter(([pair]) => pair.split('|').every(mayPlace))),
        receiverKey: receiverKey && mayPlace(receiverKey) ? receiverKey : null,
        senderKey: typeof req.query.sender === 'string' ? req.query.sender : null,
      });
      return ok(res, { hops: picks ?? [] });
    } catch (error) {
      logger.error('[API] Error resolving MeshCore route hops:', error);
      return fail(res, 500, 'INTERNAL_ERROR', 'Failed to resolve route hops');
    }
  },
);

export default router;
