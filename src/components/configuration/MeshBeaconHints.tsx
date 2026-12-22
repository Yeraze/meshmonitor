import React from 'react';
import { useTranslation } from 'react-i18next';

/** Byte counter for a MeshBeacon field the device caps, with the reason once it is over. */
export const MeshBeaconByteHint: React.FC<{ used: number; max: number }> = ({ used, max }) => {
  const { t } = useTranslation();
  const over = used > max;
  return (
    <span style={over ? { color: 'var(--color-danger)' } : undefined}>
      {t('meshbeacon_config.broadcast_message_count', '{{used}}/{{max}} bytes used', { used, max })}
      {over && (
        <>
          {'. '}
          {t('meshbeacon_config.broadcast_message_too_long', 'Over the limit. The device rejects the whole MeshBeacon config without reporting an error, so nothing would save.')}
        </>
      )}
    </span>
  );
};

/** Why a beacon that works can look broken (#6910). */
export const MeshBeaconNotes: React.FC = () => {
  const { t } = useTranslation();
  return (
    <p className="setting-description">
      {t('meshbeacon_config.broadcast_notes', 'Beacons reach direct neighbors only; no node relays them. The radio sends at most one per hour, so saving may not send one right away. It sends nothing when there is no message and no offer, when the channel is too busy, or when its role is CLIENT_HIDDEN. Other nodes show a beacon only if they listen for beacons.')}
    </p>
  );
};
