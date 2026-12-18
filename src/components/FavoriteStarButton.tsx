/**
 * The favourite star on a telemetry graph, shared by every graph that has one
 * (#6365). It is a toggle named for its graph, so a screen reader can tell the
 * stars apart and hear whether each is on; the tooltip says what a click does.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from './icons';

export interface FavoriteStarButtonProps {
  /** The graph's title, as shown above it. */
  graphName: string;
  favorited: boolean;
  onClick: React.MouseEventHandler<HTMLButtonElement>;
  /** Replaces the shared `favorite-btn` / `favorited` classes. */
  className?: string;
}

export default function FavoriteStarButton({ graphName, favorited, onClick, className }: FavoriteStarButtonProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className={className ?? `favorite-btn ${favorited ? 'favorited' : ''}`}
      onClick={onClick}
      aria-label={t('telemetry.favorite_graph', { name: graphName })}
      aria-pressed={favorited}
      title={favorited ? t('telemetry.remove_favorite') : t('telemetry.add_favorite')}
    >
      <UiIcon name={favorited ? 'favorite' : 'favoriteOff'} size={15} />
    </button>
  );
}
