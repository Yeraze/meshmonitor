import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { useToast } from '../components/ToastContainer';
import { copyTextToClipboard } from '../utils/clipboard';

/** Copies text and says in a toast whether it worked (#6963). */
export function useCopyWithToast(): (text: string) => Promise<boolean> {
  const { t } = useTranslation();
  const { showToast } = useToast();
  return useCallback(
    async (text: string) => {
      const ok = await copyTextToClipboard(text);
      if (ok) showToast(t('toast.copied_clipboard'), 'success');
      else showToast(t('workspace.tools.copy_failed'), 'error');
      return ok;
    },
    [showToast, t],
  );
}
