/**
 * A You page for a signed-out viewer (opened by URL): what the page is for, and
 * Login, which opens the sign-in dialog. The page asks the server nothing else.
 */
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import { SignInDialog } from '../auth/SignInCard';
import styles from './YouAccount.module.css';

export default function SignedOutNote({ text }: { text: string }) {
  const { t } = useTranslation();
  const [loginOpen, setLoginOpen] = useState(false);
  return (
    <div className={styles.card} data-pad="">
      <p className={styles.sheetText}>{text}</p>
      <button type="button" className={styles.btn} onClick={() => setLoginOpen(true)}>
        <UiIcon name="user" size={16} />
        {t('auth.login')}
      </button>
      <SignInDialog open={loginOpen} onClose={() => setLoginOpen(false)} />
    </div>
  );
}
