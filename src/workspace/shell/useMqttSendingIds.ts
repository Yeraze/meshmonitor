/**
 * The MQTT sources that may send over MQTT with no radio (#4305), for the
 * "Receive-only" chip. One `/mqtt/native` status read per enabled MQTT broker
 * (the only MQTT type the chip covers), on the cache entry chat uses (60 s,
 * no polling, no retry); a failed read counts as not sending.
 */
import { useQueries } from '@tanstack/react-query';
import { mqttNativeStatusQueryOptions } from '../../hooks/useMqttNativeSendStatus';
import type { WorkspaceSource } from './useWorkspaceSources';

export function useMqttSendingIds(sources: readonly WorkspaceSource[]): ReadonlySet<string> {
  const mqtt = sources.filter((s) => s.type === 'mqtt_broker' && s.status !== 'disabled');
  return useQueries({
    queries: mqtt.map((s) => mqttNativeStatusQueryOptions(s.id)),
    combine: (results) => new Set(results.flatMap((r, i) => (r.data?.enabled ? [mqtt[i].id] : []))),
  });
}
