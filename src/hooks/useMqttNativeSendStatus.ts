/**
 * MQTT-native send status for one MQTT source (#4305): whether the source may
 * send with no radio, and the node id it sends as. App reads it to show the
 * existing message composer on an MQTT source and to route its sends.
 */
import { useQuery } from '@tanstack/react-query';
import apiService, { ApiError } from '../services/api';

export interface MqttNativeStatus {
  sourceId: string;
  enabled: boolean;
  readiness: { ok: true } | { ok: false; code: 'READ_ONLY' | 'NOT_CONNECTED'; reason: string };
  identity: {
    nodeNum: number;
    nodeId: string;
    publicKey: string;
    longName: string;
    shortName: string;
    lastNodeInfoAt: number | null;
  } | null;
  identityBlocker: string | null;
  config: {
    hopLimit: number;
    maxPerMinute: number;
    maxPerHour: number;
    longName: string;
    shortName: string;
    rootTopic: string | null;
    announceChannelId: number | null;
  };
  rootTopicHint: string | null;
  effectiveRootTopic: string | null;
  limits: {
    hardMaxPerMinute: number;
    hardMaxPerHour: number;
    maxHopLimit: number;
    nodeInfoIntervalMs: number;
    longNameMaxBytes: number;
    shortNameMaxBytes: number;
  };
}

export function mqttNativeStatusQueryKey(sourceId: string | null | undefined) {
  return ['mqttNativeSend', sourceId ?? null] as const;
}

/** Refetch on focus / reconnect, except a read that was refused. */
const unlessRefused = (query: { state: { status: string } }) => query.state.status !== 'error';

/** A real refusal: the server said 403 (no messages:read on this source). */
export function isMqttNativeStatusRefusal(error: unknown): boolean {
  return error instanceof ApiError && error.status === 403;
}

/** A new reader (the composer opening) asks again over a cached 500 or network error, never a 403. */
const unlessForbidden = (query: { state: { error: unknown } }) => !isMqttNativeStatusRefusal(query.state.error);

/** The status read, shared by every reader of one source's status (one cache entry, no polling, no retry). */
export function mqttNativeStatusQueryOptions(sourceId: string | null | undefined) {
  return {
    queryKey: mqttNativeStatusQueryKey(sourceId),
    queryFn: async (): Promise<MqttNativeStatus | null> => {
      const res = await apiService.get<{ success: boolean; data: MqttNativeStatus }>(
        `/api/sources/${encodeURIComponent(sourceId as string)}/mqtt/native`,
      );
      return res?.data ?? null;
    },
    staleTime: 60_000,
    retry: false,
    // A refused read (403 without messages:read) has no data, so it would count as stale and be
    // asked again by every new reader and window focus; a save's invalidation still re-reads it.
    // Any other failure (a 500, a network error) may be over, so a new reader, such as the
    // composer opening, asks again (#6365). A good status keeps refreshing on focus and
    // reconnect, as before.
    retryOnMount: unlessForbidden,
    refetchOnWindowFocus: unlessRefused,
    refetchOnReconnect: unlessRefused,
  };
}

/** Status for an MQTT source, or null for any other source / no access. */
export function useMqttNativeSendStatus(sourceId: string | null | undefined, isMqttSource: boolean): MqttNativeStatus | null {
  const { data } = useQuery({ ...mqttNativeStatusQueryOptions(sourceId), enabled: !!sourceId && isMqttSource });
  return isMqttSource ? data ?? null : null;
}
