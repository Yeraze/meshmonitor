/**
 * Latest uptime for MeshCore node rows (#6675).
 *
 * `meshcore_nodes.uptimeSecs` is written only by the MQTT ingest manager, so
 * on a radio source every row read null and the Node Status widget showed '-'.
 * The readings are already stored as telemetry, keyed by public key:
 *  - `mc_status_uptime_secs`: remote repeater / room-server status polls and MQTT status
 *  - `mc_uptime_secs`: the local radio's stats poll
 * One grouped query per type (no per-node reads) fills the gap. No new
 * collection or polling: a node that was never asked for status stays '-'.
 */
import databaseService from '../../services/database.js';
import { MESHCORE_UPTIME_TELEMETRY_TYPE } from '../services/meshIssues/meshcoreSnapshot.js';

/** Telemetry type the local-radio stats poll writes for uptime (seconds). */
export const MESHCORE_LOCAL_UPTIME_TELEMETRY_TYPE = 'mc_uptime_secs';

type Sample = { value: number; timestamp: number };

/**
 * Set `uptimeSecs` on each row from its newest uptime telemetry sample for
 * `sourceId`. A row with no sample keeps its stored value. Returns new rows;
 * the input is not mutated.
 */
export async function attachMeshCoreUptime<T extends { publicKey: string; uptimeSecs?: number | null }>(
  nodes: T[],
  sourceId: string,
): Promise<T[]> {
  if (nodes.length === 0) return nodes;
  const maps = await Promise.all([
    databaseService.telemetry.getLatestTelemetrySampleForAllNodes(MESHCORE_UPTIME_TELEMETRY_TYPE, sourceId),
    databaseService.telemetry.getLatestTelemetrySampleForAllNodes(MESHCORE_LOCAL_UPTIME_TELEMETRY_TYPE, sourceId),
  ]);
  const newest = new Map<string, Sample>();
  for (const map of maps) {
    for (const [nodeId, sample] of map) {
      const key = nodeId.toLowerCase();
      const prior = newest.get(key);
      if (!prior || sample.timestamp > prior.timestamp) newest.set(key, sample);
    }
  }
  if (newest.size === 0) return nodes;
  return nodes.map((node) => {
    const sample = node.publicKey ? newest.get(node.publicKey.toLowerCase()) : undefined;
    return sample ? { ...node, uptimeSecs: sample.value } : node;
  });
}
