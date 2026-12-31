/**
 * Mesh-etiquette warning shown at the top of the Meshtastic and MeshCore
 * source Automation pages. One shared component for both protocols. Links to
 * the Bot, Script and Add-on Etiquette page on the docs site.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from './icons';
import { BOT_ETIQUETTE_URL } from '../constants/docsLinks';
import styles from './AutomationMeshWarning.module.css';

export const AutomationMeshWarning: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div className={styles.warning} role="note" data-testid="automation-mesh-warning">
      <h2 className={styles.title}>
        <UiIcon name="alert" size={22} className={styles.icon} />
        {t('automation.mesh_warning.title', 'Warning')}
      </h2>
      <p>
        {t('automation.mesh_warning.body',
          'Be careful and responsible with the features on this page. They broadcast over the mesh, where other users can see them as spam. They can also drain the batteries of solar-powered equipment and drown out other important traffic, making the mesh worse for everyone else.')}{' '}
        <strong>{t('automation.mesh_warning.responsibly', 'Use these features responsibly.')}</strong>
      </p>
      <p className={styles.more}>
        {t('automation.mesh_warning.local_group',
          'Before you turn on a bot, ask your local mesh group which channel or room to use, and set one up with them if your mesh has none.')}{' '}
        <a className={styles.link} href={BOT_ETIQUETTE_URL} target="_blank" rel="noopener noreferrer">
          {t('automation.mesh_warning.etiquette_link', 'Read the bot, script and add-on etiquette guide')}
        </a>
      </p>
    </div>
  );
};

export default AutomationMeshWarning;
