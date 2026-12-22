/**
 * A device's settings with no page this viewer may open. On phone the shell
 * hides its device header on settings URLs, so the card gets a settings page
 * of its own: the phone bar with Back to the device's Home, and the page's top
 * and bottom insets, as every other settings page has (CategoryPage). On
 * desktop the card alone, beside the settings list.
 */
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import bar from '../patterns/PhoneBar.module.css';
import StateView from '../patterns/StateView';
import { useIsPhone } from '../shell/useIsPhone';
import styles from './CategoryPage.module.css';

export default function SettingsDenied({ sourceId }: { sourceId: string }) {
  const { t } = useTranslation();
  const isPhone = useIsPhone();
  if (!isPhone) return <StateView kind="noPermission" />;
  return (
    <main className={styles.page} data-phone>
      <header className={`${bar.bar} ${styles.bar}`}>
        <Link to={`/source/${encodeURIComponent(sourceId)}`} className={`${bar.back} ${styles.back}`} data-testid="settings-back">
          <UiIcon name="back" size={22} />
          <span className={bar.label}>{t('workspace.tabs.home')}</span>
        </Link>
        <h1 className={`${bar.title} ${styles.barTitle}`}>{t('nav.settings')}</h1>
      </header>
      <StateView kind="noPermission" />
    </main>
  );
}
