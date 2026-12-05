import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from './icons';
import { McoImage } from './McoImage/McoImage';
import { SpipImage } from './Spip/SpipImage';
import type { ComposerPicture } from '../utils/composerPicture';
import styles from './ComposerImagePreview.module.css';

interface ComposerImagePreviewProps {
  picture: ComposerPicture;
  /** Show the text box again with the raw draft. */
  onEdit: () => void;
  /** Clear the draft. */
  onRemove: () => void;
  disabled?: boolean;
}

/**
 * Stands in for the compose text box while the draft is one picture (#6700),
 * so the user sees what will be sent instead of raw basE91 or SPIP text.
 * Shared by every composer (Meshtastic, MeshCore, Unified) through
 * MessageComposeInput; the byte counter stays where the composer draws it.
 */
const ComposerImagePreview: React.FC<ComposerImagePreviewProps> = ({ picture, onEdit, onRemove, disabled }) => {
  const { t } = useTranslation();
  return (
    <div
      className={styles.card}
      role="group"
      aria-label={t('messages.picture_preview', 'Picture to send')}
      data-testid="composer-image-preview"
    >
      <div className={styles.picture}>
        {picture.kind === 'spip' ? (
          <SpipImage image={picture.image} code={picture.code} />
        ) : (
          <McoImage payload={picture.payload} />
        )}
      </div>
      <div className={styles.actions}>
        <button type="button" className={styles.action} onClick={onEdit} disabled={disabled}>
          <UiIcon name="edit" size={14} />
          {t('messages.picture_edit_text', 'Edit text')}
        </button>
        <button type="button" className={styles.action} onClick={onRemove} disabled={disabled}>
          <UiIcon name="delete" size={14} />
          {t('messages.picture_remove', 'Remove')}
        </button>
      </div>
    </div>
  );
};

export default ComposerImagePreview;
