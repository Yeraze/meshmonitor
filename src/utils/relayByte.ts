/**
 * The byte firmware puts in `relay_node` / `next_hop` for a node (#6785).
 *
 * Firmware uses 0 to mean "unset", so a node whose number ends in 0x00 sends
 * 0xFF instead (meshtastic/firmware `NodeDB::getLastByteOfNodeNum`,
 * src/mesh/NodeDB.h). Comparing a relay byte with a raw `nodeNum & 0xff`
 * misses every such node; compare with this instead.
 */
export function relayByteOf(nodeNum: number): number {
  return (Number(nodeNum) & 0xff) || 0xff;
}
