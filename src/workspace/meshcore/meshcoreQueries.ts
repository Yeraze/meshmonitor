/**
 * The MeshCore Workspace's shared query keys and today's channel list request,
 * kept apart from `useMeshCoreLists` so the shell (the Activity bell) can read
 * channel names without pulling the sidebar's unread machinery into its chunk.
 */
import apiService from '../../services/api';
import { toChannelRow, type McChannelRow } from './meshcoreLabels';

export const mcKeys = {
  channels: (id: string) => ['workspace', 'meshcore', 'channels', id] as const,
  contacts: (id: string) => ['workspace', 'meshcore', 'contacts', id] as const,
  dmPeers: (id: string) => ['workspace', 'meshcore', 'dm-peers', id] as const,
  roomCreds: (id: string) => ['workspace', 'meshcore', 'room-creds', id] as const,
  mutes: (id: string) => ['workspace', 'meshcore', 'mutes', id] as const,
};

/** Today's channel list for a device (the Channels view's request), shared by the sidebar, the thread and Activity. */
export function channelsQuery(sourceId: string, connected: boolean) {
  return {
    queryKey: [...mcKeys.channels(sourceId), connected],
    queryFn: async (): Promise<McChannelRow[]> => {
      const raw = await apiService.get<unknown>(`/api/channels/all?sourceId=${encodeURIComponent(sourceId)}`);
      return Array.isArray(raw)
        ? raw.filter((c) => typeof c?.id === 'number').map(toChannelRow).sort((a, b) => a.id - b.id)
        : [];
    },
  };
}
