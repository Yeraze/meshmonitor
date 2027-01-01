/**
 * The CoreScope URL of a MeshCore source (#7015), for the Classic and Workspace
 * settings. Only an administrator may read or set it; for anyone else `canEdit`
 * is false and nothing is asked.
 */
import { useCallback, useEffect, useState } from 'react';
import { useAuth } from '../../../contexts/AuthContext';
import apiService from '../../../services/api';

interface UrlResponse {
  data?: { url?: string };
}

export function useCoreScopeUrl(sourceId: string) {
  const { authStatus } = useAuth();
  const canEdit = authStatus?.user?.isAdmin === true;
  const path = `/api/sources/${encodeURIComponent(sourceId)}/meshcore/corescope`;
  const [saved, setSaved] = useState('');
  const [loaded, setLoaded] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!canEdit) return;
    let cancelled = false;
    setLoaded(false);
    apiService
      .get<UrlResponse>(path)
      .then((res) => {
        if (cancelled) return;
        setSaved(res?.data?.url ?? '');
        setLoaded(true);
      })
      // Not loaded: the field stays off, so a save cannot overwrite a URL nobody saw.
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canEdit, path]);

  /** Returns null when saved, else the server's reason. */
  const save = useCallback(
    async (url: string): Promise<string | null> => {
      setSaving(true);
      try {
        const res = await apiService.put<UrlResponse>(path, { url });
        setSaved(res?.data?.url ?? '');
        return null;
      } catch (err) {
        return err instanceof Error ? err.message : String(err);
      } finally {
        setSaving(false);
      }
    },
    [path],
  );

  return { canEdit, loaded, saved, saving, save };
}
