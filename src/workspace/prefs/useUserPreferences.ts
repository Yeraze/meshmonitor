/**
 * The signed-in user's server-side preference map (`/api/user/preferences`).
 * Anonymous users read `{}` and cannot write (the server answers 403).
 */
import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import apiService from '../../services/api';

type Prefs = Record<string, unknown>;
/** The preference map's query key; whoever writes outside `setPref` invalidates it. */
export const PREFERENCES_KEY = ['user', 'preferences'];
export const prefPath = (key: string) => `/api/user/preferences/${encodeURIComponent(key)}`;

export function useUserPreferences({ enabled = true }: { enabled?: boolean } = {}): {
  prefs: Prefs;
  isLoading: boolean;
  isSuccess: boolean;
  isError: boolean;
  setPref(key: string, value: unknown): Promise<void>;
  deletePref(key: string): Promise<void>;
} {
  const queryClient = useQueryClient();
  const { data, isPending, isSuccess, isError } = useQuery({
    queryKey: PREFERENCES_KEY,
    enabled,
    queryFn: async () =>
      (await apiService.get<{ data?: { preferences?: Prefs } }>('/api/user/preferences')).data?.preferences ?? {},
    staleTime: 5 * 60_000,
  });

  // Optimistic: apply this key locally, send, and on failure put back only this key, and only while
  // it still holds the value this save set. A concurrent save of another key (or a later save of this
  // one) keeps its value; the refetch after a failure reconciles with the server.
  const mutate = useCallback(
    async (key: string, next: { present: true; value: unknown } | { present: false }, send: () => Promise<unknown>) => {
      await queryClient.cancelQueries({ queryKey: PREFERENCES_KEY });
      const prev = queryClient.getQueryData<Prefs>(PREFERENCES_KEY) ?? {};
      const hadKey = Object.prototype.hasOwnProperty.call(prev, key);
      const before = prev[key];
      queryClient.setQueryData<Prefs>(PREFERENCES_KEY, (cur = {}) => {
        if (next.present) return { ...cur, [key]: next.value };
        const { [key]: _dropped, ...rest } = cur;
        return rest;
      });
      try {
        await send();
      } catch (err) {
        queryClient.setQueryData<Prefs>(PREFERENCES_KEY, (cur) => {
          if (!cur) return cur;
          const holdsOurs = next.present
            ? Object.prototype.hasOwnProperty.call(cur, key) && Object.is(cur[key], next.value)
            : !Object.prototype.hasOwnProperty.call(cur, key);
          if (!holdsOurs) return cur;
          if (hadKey) return { ...cur, [key]: before };
          const { [key]: _optimistic, ...rest } = cur;
          return rest;
        });
        void queryClient.invalidateQueries({ queryKey: PREFERENCES_KEY });
        throw err;
      }
      // A write before the first load landed leaves only that key in the cache.
      void queryClient.invalidateQueries({ queryKey: PREFERENCES_KEY });
    },
    [queryClient],
  );

  const setPref = useCallback(
    (key: string, value: unknown) =>
      mutate(key, { present: true, value }, () => apiService.put(prefPath(key), { value })),
    [mutate],
  );
  const deletePref = useCallback(
    (key: string) => mutate(key, { present: false }, () => apiService.delete(prefPath(key))),
    [mutate],
  );

  return { prefs: data ?? {}, isLoading: isPending, isSuccess, isError, setPref, deletePref };
}

export function useUserPreference<T>(key: string, fallback: T): [T, (v: T) => Promise<void>] {
  const { prefs, setPref } = useUserPreferences();
  const set = useCallback((v: T) => setPref(key, v), [setPref, key]);
  return [(prefs[key] as T | undefined) ?? fallback, set];
}
