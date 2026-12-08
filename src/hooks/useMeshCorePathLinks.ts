/**
 * useMeshCorePathLinks — MeshCore path segments learned passively from the
 * relay paths of received packets (`/api/sources/:id/meshcore/path-links`).
 *
 * Pass only MeshCore source ids (device or MQTT-fed). Disabled (no request)
 * while the map's Show Paths toggle is off. Refreshes every minute while
 * enabled: an HTTP poll of stored rows, nothing touches the mesh.
 */
import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetchMeshCorePathLinks } from '../services/analysisApi';
import { mergeMeshCorePathLinks, type MeshCorePathLinkDto } from '../utils/meshcorePathLinks';

export const MESHCORE_PATH_LINKS_REFETCH_MS = 60_000;

export function useMeshCorePathLinks(args: { enabled: boolean; sources: string[] }): MeshCorePathLinkDto[] {
  const on = args.enabled && args.sources.length > 0;
  const query = useQuery({
    queryKey: ['meshcore', 'pathLinks', args.sources],
    enabled: on,
    refetchInterval: on ? MESHCORE_PATH_LINKS_REFETCH_MS : false,
    queryFn: ({ signal }) => fetchMeshCorePathLinks({ sources: args.sources, signal }),
  });
  return useMemo(
    () => (on ? mergeMeshCorePathLinks(query.data?.items ?? []) : []),
    [on, query.data],
  );
}
