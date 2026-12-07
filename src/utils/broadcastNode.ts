/**
 * Node number of the Meshtastic broadcast address (!ffffffff).
 *
 * MeshMonitor stores a synthetic "Broadcast" row with this number so that
 * `messages.toNodeNum` always has a valid FK target (see
 * `ensureBroadcastNode()` in `src/services/database.ts`). It is not a real
 * node, so it must never be listed, favorited or ignored (#6771).
 */
export const BROADCAST_NODE_NUM = 0xffffffff;
