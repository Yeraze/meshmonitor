/**
 * MQTT overlap and loop warnings (#5794 Phase 3) from GET /api/mqtt/overlaps.
 *
 * The server filters by the viewer's permissions; a caller who may not see
 * broker endpoints gets an empty list. Signed-out viewers do not ask.
 */
import { useQuery, type QueryClient } from '@tanstack/react-query';
import api from '../services/api';
import type { MqttOverlapWarning } from '../utils/mqttOverlap';

export const MQTT_OVERLAP_QUERY_KEY = ['mqtt', 'overlaps'] as const;

interface OverlapResponse {
  success: boolean;
  data?: { available: boolean; warnings: MqttOverlapWarning[] };
}

export async function fetchMqttOverlapWarnings(): Promise<MqttOverlapWarning[]> {
  const body = await api.get<OverlapResponse>('/api/mqtt/overlaps');
  return body?.data?.warnings ?? [];
}

/**
 * Fresh warnings after a save, shared with the dashboard's cached copy. An
 * error yields an empty list: a failed check must never stop a save.
 */
export async function refreshMqttOverlapWarnings(queryClient: QueryClient): Promise<MqttOverlapWarning[]> {
  try {
    return await queryClient.fetchQuery({
      queryKey: MQTT_OVERLAP_QUERY_KEY,
      queryFn: fetchMqttOverlapWarnings,
      staleTime: 0,
    });
  } catch {
    return [];
  }
}

export function useMqttOverlapWarnings(enabled: boolean): MqttOverlapWarning[] {
  const query = useQuery({
    queryKey: MQTT_OVERLAP_QUERY_KEY,
    queryFn: fetchMqttOverlapWarnings,
    enabled,
    // Configuration changes rarely; a save refreshes it at once.
    refetchInterval: 60_000,
    retry: false,
  });
  return enabled ? query.data ?? [] : [];
}

/**
 * Dismiss or restore one warning for everyone (#6753; needs sources:write),
 * then refresh the shared copy so the dashboard badges follow.
 */
export async function setMqttOverlapDismissed(
  queryClient: QueryClient,
  key: string,
  dismissed: boolean,
): Promise<void> {
  await api.post('/api/mqtt/overlaps/dismissals', { key, dismissed });
  await queryClient.invalidateQueries({ queryKey: MQTT_OVERLAP_QUERY_KEY });
}
