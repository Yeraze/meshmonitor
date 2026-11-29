/**
 * Battery chemistry per node (#6600): the operator's choices, and an estimator
 * that turns a voltage into "~NN%" for nodes that report no battery percent.
 */
import { useCallback, useContext } from 'react';
import { QueryClient, QueryClientContext, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import apiService from '../services/api';
import {
  batteryChemistryKey,
  estimateBatteryPercent,
  isBatteryChemistry,
  type BatteryChemistry,
} from '../utils/batteryChemistry';

export const BATTERY_CHEMISTRY_QUERY_KEY = ['batteryChemistry'] as const;

type ChemistryMap = Record<string, BatteryChemistry>;

/** nodeId (lowercased) → chosen chemistry. Nodes without a row use the default. */
export function useBatteryChemistryMap(): ChemistryMap {
  // Display surfaces that render this (node chips, popups) are also rendered
  // by tests without a QueryClientProvider. There, fall back to an idle client
  // and show the default chemistry instead of throwing.
  const client = useContext(QueryClientContext);
  const { data } = useQuery({
    enabled: client !== undefined,
    queryKey: BATTERY_CHEMISTRY_QUERY_KEY,
    queryFn: async () => {
      const body = await apiService.get<{ data?: Record<string, unknown> }>('/api/battery-chemistry');
      const out: ChemistryMap = {};
      for (const [k, v] of Object.entries(body?.data ?? {})) if (isBatteryChemistry(v)) out[k] = v;
      return out;
    },
    staleTime: 60_000,
    // The idle client never fetches; an infinite gcTime keeps it from leaving
    // a garbage-collection timer behind on unmount.
    ...(client ? {} : { gcTime: Infinity }),
  }, client ?? idleClient());
  return data ?? EMPTY;
}
const EMPTY: ChemistryMap = {};
// Built on first use, not at import: test files that mock
// @tanstack/react-query without QueryClient still import this module.
let idle: QueryClient | undefined;
const idleClient = () => (idle ??= new QueryClient());

/** The stored chemistry for `nodeId`, or null when it uses the default. */
export function chemistryFor(map: ChemistryMap, nodeId: string | null | undefined): BatteryChemistry | null {
  const key = batteryChemistryKey(nodeId);
  return key ? map[key] ?? null : null;
}

/**
 * `(nodeId, volts) → estimated percent | null`. Takes volts, the unit every
 * display surface already holds.
 */
export function useBatteryEstimate(): (nodeId: string | null | undefined, volts: number | null | undefined) => number | null {
  const map = useBatteryChemistryMap();
  return useCallback(
    (nodeId, volts) => (volts == null ? null : estimateBatteryPercent(volts * 1000, chemistryFor(map, nodeId))),
    [map],
  );
}

/** Set (or with `null`, clear back to the default) a node's chemistry. */
export function useSetBatteryChemistry() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ nodeId, chemistry }: { nodeId: string; chemistry: BatteryChemistry | null }) =>
      apiService.put(`/api/battery-chemistry/${encodeURIComponent(nodeId)}`, { chemistry }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: BATTERY_CHEMISTRY_QUERY_KEY });
    },
  });
}
