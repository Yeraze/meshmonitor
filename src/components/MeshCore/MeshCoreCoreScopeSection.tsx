/** Classic settings for the CoreScope observer count (#7015): one URL per source, empty = off. */
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../ToastContainer';
import { useCoreScopeUrl } from './hooks/useCoreScopeUrl';
import styles from './MeshCoreCoreScopeSection.module.css';

export const MeshCoreCoreScopeSection: React.FC<{ sourceId: string }> = ({ sourceId }) => {
  const { t } = useTranslation();
  const { showToast } = useToast();
  const { canEdit, loaded, saved, saving, save } = useCoreScopeUrl(sourceId);
  const [draft, setDraft] = useState('');
  useEffect(() => setDraft(saved), [saved]);
  if (!canEdit) return null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const error = await save(draft);
    showToast(error ?? t('meshcore.corescope.saved', 'CoreScope URL saved'), error ? 'error' : 'success');
  };

  return (
    <form className="form-section" data-testid="meshcore-corescope-settings" onSubmit={(e) => void onSubmit(e)}>
      <h3>{t('meshcore.corescope.title', 'CoreScope observers')}</h3>
      <label htmlFor="meshcore-corescope-url">{t('meshcore.corescope.url_label', 'CoreScope URL')}</label>
      <div className={styles.row}>
        <input
          id="meshcore-corescope-url"
          type="url"
          value={draft}
          placeholder="https://corescope.example.com"
          disabled={!loaded || saving}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" disabled={!loaded || saving || draft.trim() === saved}>
          {t('common.save', 'Save')}
        </button>
      </div>
      <p className="hint">{t('meshcore.corescope.help')}</p>
    </form>
  );
};
