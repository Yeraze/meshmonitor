/**
 * The viewer's Channel Database entries (server-decrypted channels), which
 * name and gate channels 100+ as in Classic's Channels tab. App reads them
 * once on mount; here they are read only when a channel 100+ is in view, and
 * shared by the sidebar list and the thread through the query cache.
 */
import { useQuery } from '@tanstack/react-query';
import apiService, { ApiError, type ChannelDatabaseEntry } from '../../services/api';

const EMPTY: ChannelDatabaseEntry[] = [];

export function useChannelDatabaseEntries(enabled: boolean): { entries: ChannelDatabaseEntry[]; isPending: boolean } {
  const { data, isPending } = useQuery({
    queryKey: ['channelDatabase', 'meshtastic'],
    // As App: a viewer with no access gets no entries. The server answers 403 when the viewer holds
    // neither channel_database:read nor a per-entry grant (only the server knows the grants, so the
    // request must go out once); that answer is cached as "no entries", so opening another channel
    // 100+ does not send the refused request again until the cache goes stale.
    queryFn: async () => {
      try {
        return (await apiService.getChannelDatabaseEntries()).data ?? EMPTY;
      } catch (err) {
        if (err instanceof ApiError && (err.status === 401 || err.status === 403)) return EMPTY;
        throw err;
      }
    },
    enabled,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return { entries: data ?? EMPTY, isPending: enabled && isPending };
}
