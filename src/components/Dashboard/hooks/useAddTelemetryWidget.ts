/**
 * Add a telemetry widget from the Add Widget node picker (#6599). This IS
 * the node-detail star: the same favorites setting, written by the same
 * mutation, so the star and the widget stay in sync.
 */
import { useCallback, type Dispatch, type SetStateAction } from 'react';
import { logger } from '../../../utils/logger';
import { useToggleFavorite } from '../../../hooks/useFavorites';
import type { FavoriteChart } from '../types';

export function useAddTelemetryWidget({
  baseUrl,
  favorites,
  setFavorites,
}: {
  baseUrl: string;
  favorites: FavoriteChart[];
  setFavorites: Dispatch<SetStateAction<FavoriteChart[]>>;
}): (nodeId: string, telemetryType: string) => Promise<void> {
  const toggleFavoriteMutation = useToggleFavorite({
    baseUrl,
    onError: (message) => logger.error('Error adding telemetry widget:', message),
  });
  return useCallback(
    async (nodeId: string, telemetryType: string) => {
      if (favorites.some(f => f.nodeId === nodeId && f.telemetryType === telemetryType)) return;
      const current = new Set(favorites.filter(f => f.nodeId === nodeId).map(f => f.telemetryType));
      await toggleFavoriteMutation.mutateAsync({ nodeId, telemetryType, currentFavorites: current });
      setFavorites(prev =>
        prev.some(f => f.nodeId === nodeId && f.telemetryType === telemetryType)
          ? prev
          : [...prev, { nodeId, telemetryType }],
      );
    },
    [favorites, setFavorites, toggleFavoriteMutation],
  );
}
