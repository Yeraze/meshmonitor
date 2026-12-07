/**
 * Mesh-etiquette warning shown at the top of the Meshtastic and MeshCore
 * source Automation pages. One shared component for both protocols.
 */
import React from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from './icons';
import styles from './AutomationMeshWarning.module.css';

export const AutomationMeshWarning: React.FC = () => {
  const { t } = useTranslation();
  return (
    <div className={styles.warning} role="note" data-testid="automation-mesh-warning">
      <UiIcon name="alert" size={18} className={styles.icon} />
      <div>
        <strong>{t('automation.mesh_warning.title', 'Warning')}</strong>
        <p>
          {t('automation.mesh_warning.body',
            'Be careful and responsible with the features on this page. They broadcast over the mesh, where other users can see them as spam. They can also drain the batteries of solar-powered equipment and drown out other important traffic, making the mesh worse for everyone else. Use these features responsibly.')}
        </p>
      </div>
    </div>
  );
};

export default AutomationMeshWarning;
