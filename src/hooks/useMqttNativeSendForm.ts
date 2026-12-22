/**
 * The form behind MQTT-native send's settings (#4305), shared by Classic's
 * MqttNativeSendSection and the Workspace's Send over MQTT page: loads
 * `/api/sources/:id/mqtt/native`, keeps a draft of the names, root topic and
 * limits, and saves through the same route (the server clamps everything
 * again). Turning it on carries a typed, unsaved root topic in the same PUT,
 * as the server refuses to turn on without one. Saving never sends a message.
 */
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { ApiError } from '../services/api';
import { useCsrfFetch } from './useCsrfFetch';
import { useToast } from '../components/ToastContainer';
import { isMqttNativeStatusRefusal, mqttNativeStatusQueryKey, mqttNativeStatusQueryOptions, type MqttNativeStatus } from './useMqttNativeSendStatus';

export interface MqttNativeSendDraft {
  hopLimit: number;
  maxPerMinute: number;
  maxPerHour: number;
  longName: string;
  shortName: string;
  rootTopic: string;
}

/**
 * The query client when one is mounted. Settings surfaces render in tests
 * (and could render) without a QueryClientProvider; the form still works
 * there, it just cannot nudge App's composer status to refresh.
 */
function useOptionalQueryClient(): QueryClient | null {
  try {
    return useQueryClient();
  } catch {
    return null;
  }
}

function draftFrom(status: MqttNativeStatus): MqttNativeSendDraft {
  return {
    hopLimit: status.config.hopLimit,
    maxPerMinute: status.config.maxPerMinute,
    maxPerHour: status.config.maxPerHour,
    longName: status.config.longName,
    shortName: status.config.shortName,
    rootTopic: status.config.rootTopic ?? '',
  };
}

export function useMqttNativeSendForm({ baseUrl, sourceId }: { baseUrl: string; sourceId: string }) {
  const { t } = useTranslation();
  const csrfFetch = useCsrfFetch();
  const { showToast } = useToast();
  const queryClient = useOptionalQueryClient();
  const [status, setStatus] = useState<MqttNativeStatus | null>(null);
  const [draft, setDraft] = useState<MqttNativeSendDraft | null>(null);
  const [saving, setSaving] = useState(false);
  // Why the status read failed: 'forbidden' (403) or 'failed'; null while loading or loaded.
  const [loadError, setLoadError] = useState<'forbidden' | 'failed' | null>(null);
  // Try again counts per source: after a retry on one source, another source's cached refusal is
  // still shown as is, not refetched. Reset during render when the source changes.
  const [retry, setRetry] = useState({ sourceId, n: 0 });
  if (retry.sourceId !== sourceId) setRetry({ sourceId, n: 0 });
  const attempt = retry.sourceId === sourceId ? retry.n : 0;
  const reload = useCallback(() => setRetry((r) => ({ sourceId: r.sourceId, n: r.n + 1 })), []);

  useEffect(() => {
    let cancelled = false;
    setStatus(null);
    setLoadError(null);
    const options = mqttNativeStatusQueryOptions(sourceId);
    // Through the shared cache entry (the shell's chip reads it too): a refusal (403) already there
    // is shown as is, and only Try again asks again. Anything else, a cached 500 or network error
    // included, is read fresh (#6365).
    const cached = queryClient?.getQueryState(options.queryKey);
    const load = (): Promise<MqttNativeStatus | null> =>
      !queryClient ? options.queryFn()
        : attempt === 0 && cached?.status === 'error' && isMqttNativeStatusRefusal(cached.error) ? Promise.reject(cached.error)
          : queryClient.fetchQuery({ ...options, staleTime: 0 });
    void (async () => {
      try {
        const data = await load();
        if (cancelled) return;
        if (data) {
          setStatus(data);
          setDraft(draftFrom(data));
        } else setLoadError('failed');
      } catch (err) {
        if (!cancelled) setLoadError(err instanceof ApiError && err.status === 403 ? 'forbidden' : 'failed');
      }
    })();
    return () => { cancelled = true; };
  }, [sourceId, attempt, queryClient]);

  const save = useCallback(async (body: Record<string, unknown>) => {
    setSaving(true);
    try {
      const res = await csrfFetch(`${baseUrl}/api/sources/${encodeURIComponent(sourceId)}/mqtt/native`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        showToast(json?.error ?? t('settings.mqtt_native.save_failed', 'Failed to save MQTT-native send'), 'error');
        return;
      }
      setStatus(json.data as MqttNativeStatus);
      // Re-seed only the fields this save sent (the server may clamp them): the switch's save sends
      // `enabled` alone, and must not wipe the page's other unsaved edits.
      const saved = draftFrom(json.data as MqttNativeStatus);
      setDraft((d) => {
        if (!d) return saved;
        const next = { ...d };
        for (const key of Object.keys(saved) as (keyof MqttNativeSendDraft)[]) {
          if (key in body) (next as Record<string, unknown>)[key] = saved[key];
        }
        return next;
      });
      // Lets App show or hide the composer for this source right away.
      void queryClient?.invalidateQueries({ queryKey: mqttNativeStatusQueryKey(sourceId) });
      showToast(t('settings.mqtt_native.saved', 'MQTT-native send saved'), 'success');
    } catch {
      showToast(t('settings.mqtt_native.save_failed', 'Failed to save MQTT-native send'), 'error');
    } finally {
      setSaving(false);
    }
  }, [baseUrl, sourceId, csrfFetch, showToast, t, queryClient]);

  const setText = (key: 'longName' | 'shortName' | 'rootTopic', value: string) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));
  const setNumber = (key: 'hopLimit' | 'maxPerMinute' | 'maxPerHour', value: number) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const typedTopic = draft?.rootTopic.trim() ?? '';
  const setEnabled = (on: boolean) => {
    const body: Record<string, unknown> = { enabled: on };
    if (on && typedTopic && typedTopic !== (status?.config.rootTopic ?? '')) body.rootTopic = typedTopic;
    return save(body);
  };
  const saveSettings = () =>
    draft
      ? save({
          hopLimit: draft.hopLimit,
          maxPerMinute: draft.maxPerMinute,
          maxPerHour: draft.maxPerHour,
          longName: draft.longName,
          shortName: draft.shortName,
          rootTopic: typedTopic === '' ? null : typedTopic,
        })
      : Promise.resolve();
  /** The server turns it on only with a root topic: typed, saved or the broker's hint. */
  const canTurnOn = !!status && !!(typedTopic || status.config.rootTopic || status.rootTopicHint);
  const readOnly = !!status && !status.readiness.ok && status.readiness.code === 'READ_ONLY';

  return { status, draft, saving, loadError, reload, setText, setNumber, setEnabled, saveSettings, canTurnOn, readOnly };
}
