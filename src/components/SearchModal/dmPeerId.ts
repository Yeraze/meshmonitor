import type { SearchResult } from './SearchModal';

/**
 * The other end of a DM result: `to` for a message we sent, `from` for one we
 * received. `from` alone would open a DM with ourselves for our own sends.
 */
export function dmPeerId(result: SearchResult, localNodeId?: string | null): string | undefined {
  const fromId = result.fromNodeId ?? (result.fromNodeNum != null ? `!${result.fromNodeNum.toString(16).padStart(8, '0')}` : undefined);
  const toId = result.toNodeId ?? (result.toNodeNum != null ? `!${result.toNodeNum.toString(16).padStart(8, '0')}` : undefined);
  return localNodeId && fromId === localNodeId ? toId : fromId;
}
