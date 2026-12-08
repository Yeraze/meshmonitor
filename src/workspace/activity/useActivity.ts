/**
 * One device's Activity feed (Task 2.8, notes cs1/cs2): replies to, reactions
 * on and @mentions of its own node, read from `GET /api/sources/:id/activity`
 * (Task 2.7). Read-only: nothing here sends on the mesh.
 *
 * - Paging (Ruling AT): `hasMore` is the last page's `nextBefore !== null`. A
 *   page can be empty with `nextBefore` set (the server scans at most 2,000
 *   rows), so `fetchMore` walks past empty pages, up to `EMPTY_PAGE_CAP`.
 * - Last seen: the user preference `workspace.activity.<sourceId>` (ms).
 *   `unseenCount` counts loaded items newer than it; `markSeen` writes the
 *   newest item's time and rejects when the write fails (`useMarkSeen` toasts).
 *   An anonymous viewer has no preferences: no count, no write. On a first
 *   visit (no mark stored) nothing counts as unseen, and the mark is written
 *   once at the newest loaded item (C16/Q7): one preference write per device.
 * - Fresh data (Ruling N), with no timer of its own: `message:new` on the
 *   source's socket where a WebSocketProvider is above; elsewhere (the shell's
 *   bell and tab bar) a change in the unread counts the shell already polls
 *   for the device (read from the cache, never fetched here).
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useToast } from '../../components/ToastContainer';
import { useAuth } from '../../contexts/AuthContext';
import { useOptionalSocket } from '../../contexts/WebSocketContext';
import { useOpenDeviceUnread } from '../shell/shellUnread';
import apiService from '../../services/api';
import type { ActivityItem, ActivityPage } from '../../types/activity';
import { useUserPreferences } from '../prefs/useUserPreferences';

const PAGE_SIZE = 50;
/** Pages one `fetchMore` may fetch while they come back empty (Ruling AT). */
const EMPTY_PAGE_CAP = 5;

export const activityPrefKey = (sourceId: string) => `workspace.activity.${sourceId}`;

export interface Activity {
  items: ActivityItem[];
  fetchMore(): Promise<void>;
  hasMore: boolean;
  isLoading: boolean;
  isError: boolean;
  isFetchingMore: boolean;
  unseenCount: number;
  /** Items newer than this are unseen; null for an anonymous viewer or before the pref loads. */
  lastSeen: number | null;
  markSeen(): Promise<void>;
}

export function useActivity(sourceId: string | null | undefined, { enabled = true }: { enabled?: boolean } = {}): Activity {
  const { authStatus } = useAuth();
  const signedIn = authStatus?.authenticated === true;
  const on = enabled && !!sourceId;

  const query = useInfiniteQuery({
    queryKey: ['workspace', 'activity', sourceId],
    enabled: on,
    initialPageParam: null as { before: number; beforeId: string | null } | null,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams({ limit: String(PAGE_SIZE) });
      if (pageParam !== null) {
        qs.set('before', String(pageParam.before));
        if (pageParam.beforeId) qs.set('beforeId', pageParam.beforeId);
      }
      const res = await apiService.get<{ data: ActivityPage }>(`/api/sources/${encodeURIComponent(sourceId!)}/activity?${qs}`);
      return res.data;
    },
    getNextPageParam: (last) =>
      last.nextBefore === null ? null : { before: last.nextBefore, beforeId: last.nextBeforeId ?? null },
  });
  const { data, refetch, fetchNextPage } = query;
  const items = useMemo(() => data?.pages.flatMap((p) => p.items) ?? [], [data]);
  const last = data?.pages[data.pages.length - 1];
  const hasMore = !!last && last.nextBefore !== null;

  const fetchMore = useCallback(async () => {
    if (!hasMore) return;
    for (let i = 0; i < EMPTY_PAGE_CAP; i++) {
      const r = await fetchNextPage({ cancelRefetch: false });
      const page = r.data?.pages[r.data.pages.length - 1];
      if (!page || page.items.length > 0 || page.nextBefore === null) return;
    }
  }, [hasMore, fetchNextPage]);

  // A burst of messages shares one in-flight refetch.
  const refresh = useCallback(() => void refetch({ cancelRefetch: false }), [refetch]);
  const socket = useOptionalSocket();
  useEffect(() => {
    if (!socket || !on) return;
    const onNew = (m: { sourceId?: string } | undefined) => {
      if (!m?.sourceId || m.sourceId === sourceId) refresh();
    };
    socket.on('message:new', onNew);
    return () => {
      socket.off('message:new', onNew);
    };
  }, [socket, on, sourceId, refresh]);

  // The shell's open-device poll, read without polling.
  const { data: unread } = useOpenDeviceUnread(sourceId);
  const prevUnread = useRef(unread);
  useEffect(() => {
    const prev = prevUnread.current;
    prevUnread.current = unread;
    if (!socket && on && prev !== undefined && prev !== unread) refresh();
  }, [unread, socket, on, refresh]);

  const { prefs, isSuccess, setPref } = useUserPreferences({ enabled: signedIn });
  const prefKey = sourceId ? activityPrefKey(sourceId) : null;
  const ready = signedIn && isSuccess && prefKey !== null;
  const stored = prefKey ? prefs[prefKey] : undefined;
  // No mark yet (first visit): everything already there reads as seen.
  const lastSeen = ready ? (stored === undefined || stored === null ? Number.POSITIVE_INFINITY : Number(stored)) : null;
  const unseenCount = lastSeen === null ? 0 : items.filter((i) => i.timestamp > lastSeen).length;

  const newest = items[0]?.timestamp;
  // Seed the first visit's mark once per device; a failed write just tries again on a later visit.
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (!ready || !prefKey || (stored !== undefined && stored !== null) || newest === undefined || seeded.current === prefKey) return;
    seeded.current = prefKey;
    setPref(prefKey, newest).catch(() => {});
  }, [ready, prefKey, stored, newest, setPref]);
  const markSeen = useCallback(async () => {
    if (lastSeen === null || !sourceId || newest === undefined || newest <= lastSeen) return;
    // A failed write rolls the pref back (the badge stays) and rejects, for the caller's toast.
    await setPref(activityPrefKey(sourceId), newest);
  }, [lastSeen, sourceId, newest, setPref]);

  return {
    items,
    fetchMore,
    hasMore,
    isLoading: on && query.isPending,
    isError: query.isError,
    isFetchingMore: query.isFetchingNextPage,
    unseenCount,
    lastSeen,
    markSeen,
  };
}

/** Mark all read for a page or panel (inside a ToastProvider): a failed write says so, as DmInbox's. */
export function useMarkSeen(activity: Pick<Activity, 'markSeen'>): () => void {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { markSeen } = activity;
  return useCallback(() => {
    markSeen().catch(() => showToast(t('workspace.activity.mark_read_failed'), 'error'));
  }, [markSeen, showToast, t]);
}
