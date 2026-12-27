import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import apiService from '../../services/api';
import { useToast } from '../ToastContainer';

/**
 * The slot a source's traceroutes go out on (#6954); null = automatic. Saved on
 * click: it is a MeshMonitor setting, so the device is never written.
 */
export function useTracerouteChannel(sourceId: string | null | undefined) {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const [slot, setSlotState] = useState<number | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const url = `/api/settings${sourceId ? `?sourceId=${encodeURIComponent(sourceId)}` : ''}`;

  useEffect(() => {
    let current = true;
    setSlotState(null);
    apiService.get<Record<string, string>>(url)
      .then((s) => {
        const raw = s?.tracerouteChannel;
        if (current) setSlotState(/^[0-7]$/.test(raw ?? '') ? Number(raw) : null);
      })
      .catch(() => { /* No settings access: the control stays on automatic and disabled. */ });
    return () => { current = false; };
  }, [url]);

  const setSlot = useCallback(async (next: number | null) => {
    setIsSaving(true);
    try {
      await apiService.post(url, { tracerouteChannel: next === null ? 'auto' : String(next) });
      setSlotState(next);
    } catch (error) {
      console.error('Failed to save the traceroute channel:', error);
      showToast(t('automation.settings_save_failed'), 'error');
    } finally {
      setIsSaving(false);
    }
  }, [url, showToast, t]);

  return { slot, isSaving, setSlot };
}
