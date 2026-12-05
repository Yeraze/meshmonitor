/**
 * MQTT overlap and loop warnings (#5794 Phase 3).
 *
 *   GET /api/mqtt/overlaps   { available, warnings }
 *
 * Advisory only. The rules live in `src/utils/mqttOverlap.ts`; this route
 * gathers their inputs and applies the viewer's permissions:
 *
 *   - `sources:read` (a global resource) opens the route. The warnings come
 *     from broker hosts and topics, which `sourceConfigRedaction.ts` shows only
 *     to a signed-in `sources:read` holder, so anyone else (the anonymous
 *     account included) gets `available: false` and no warnings.
 *   - A source joins the check only if the viewer is an admin or holds a grant
 *     on it. A warning never names any other source, and a loop or overlap
 *     through one is not reported.
 *   - A node's MQTT module config and channel flags are device configuration:
 *     used only with `configuration:read` on that node's source, as for the
 *     dashboard's client-proxy warning. Without it the node is reported as
 *     "could not be checked", never as clear.
 *
 * A warning holds source ids, names and at most one topic filter: no host,
 * URL or credential.
 *
 * Mesh impact: none. It reads the database and in-memory device state; it
 * sends nothing to a radio or a broker and arms no timer.
 */
import os from 'node:os';
import { Router, type Request, type Response } from 'express';
import databaseService from '../../services/database.js';
import { requirePermission } from '../auth/authMiddleware.js';
import { ok, fail } from '../utils/apiResponse.js';
import { holdsAnyGrantOn, loadSourcePermissions } from '../utils/sourcePermissions.js';
import { mayViewSourceEndpointWith } from '../utils/sourceConfigRedaction.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { isMeshtasticManager } from '../sourceManagerTypes.js';
import { logger } from '../../utils/logger.js';
import {
  detectMqttOverlaps,
  type NodeMqttState,
  type NodeMqttUnavailable,
} from '../../utils/mqttOverlap.js';
import type { User } from '../../types/auth.js';

/** A node's MQTT state as the device last reported it, or why there is none. */
async function readNodeMqtt(sourceId: string): Promise<NodeMqttState | NodeMqttUnavailable> {
  const manager = sourceManagerRegistry.getManager(sourceId);
  if (!manager || !isMeshtasticManager(manager)) return 'not_loaded';
  const mqtt = manager.getActualModuleConfig()?.mqtt;
  if (!mqtt) return 'not_loaded';
  // Rows come from the device's channel config (role 0 = disabled).
  const channels = (await databaseService.channels.getAllChannels(sourceId)).filter(
    (c) => c.role !== null && c.role !== undefined && Number(c.role) !== 0,
  );
  if (channels.length === 0) return 'not_loaded';
  return {
    enabled: mqtt.enabled === true,
    proxyToClient: mqtt.proxyToClientEnabled === true,
    address: typeof mqtt.address === 'string' ? mqtt.address : '',
    tlsEnabled: mqtt.tlsEnabled === true,
    root: typeof mqtt.root === 'string' ? mqtt.root : '',
    uplinkChannels: channels.filter((c) => c.uplinkEnabled).length,
    downlinkChannels: channels.filter((c) => c.downlinkEnabled).length,
  };
}

export function createMqttOverlapRouter(): Router {
  const router = Router();

  router.get('/', requirePermission('sources', 'read'), async (req: Request, res: Response) => {
    try {
      const user = req.user as User | undefined;
      const permissions = await loadSourcePermissions(user);
      if (!mayViewSourceEndpointWith(user, permissions)) {
        return ok(res, { available: false, warnings: [] });
      }
      const canReadSource = (id: string) => permissions.isAdmin || holdsAnyGrantOn(permissions, id);
      const sources = (await databaseService.sources.getAllSources()).filter((s) => canReadSource(s.id));

      const nodeStates = new Map<string, NodeMqttState | NodeMqttUnavailable>();
      for (const s of sources) {
        if (s.type !== 'meshtastic_tcp' || s.enabled === false) continue;
        nodeStates.set(
          s.id,
          permissions.can('configuration', 'read', s.id) ? await readNodeMqtt(s.id) : 'no_permission',
        );
      }

      const warnings = detectMqttOverlaps({
        sources,
        canReadSource,
        nodeMqtt: (id) => nodeStates.get(id) ?? 'not_loaded',
        localHosts: [os.hostname()],
      });
      return ok(res, { available: true, warnings });
    } catch (error) {
      logger.error('Error checking MQTT overlaps:', error);
      return fail(res, 500, 'INTERNAL_ERROR', 'Failed to check MQTT overlaps');
    }
  });

  return router;
}

export default createMqttOverlapRouter();
