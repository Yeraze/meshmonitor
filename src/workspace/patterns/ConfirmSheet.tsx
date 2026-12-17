/**
 * ConfirmSheet (spec §5.7): the Workspace's confirm for destructive and transmitting actions. A `Sheet`
 * (right-docked on desktop, bottom on phone). With `confirmWord` the confirm
 * stays disabled until it is typed, case-sensitive and trimmed, as
 * today's typed confirm dialog (`typed_confirm.prompt` is its label). While `busy`
 * nothing dismisses it: Cancel, Esc, the backdrop and the close button wait.
 */
import { useId, useState, type FormEvent, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import Sheet from './Sheet';
import styles from './ConfirmSheet.module.css';

export interface ConfirmSheetProps {
  open: boolean;
  title: ReactNode;
  body?: ReactNode;
  consequences?: string[];
  confirmLabel: string;
  cancelLabel?: string;
  confirmWord?: string;
  danger?: boolean;
  busy?: boolean;
  /** Keeps the confirm off, e.g. until a choice in `body` is made. */
  confirmDisabled?: boolean;
  /**
   * A rejected promise (or a throw) keeps the sheet open and shows the error
   * inline (the Error's message, else the generic `errors.generic` copy); the
   * confirm stays available for a retry. The caller owns `busy` and closing.
   */
  onConfirm(): void | Promise<void>;
  onCancel(): void;
  /** false: Enter in a field does not confirm; only the button does (sheets that transmit, Ruling BH). Default true. */
  submitOnEnter?: boolean;
}

export default function ConfirmSheet(props: ConfirmSheetProps) {
  return props.open ? <OpenConfirm {...props} /> : null;
}

/** Mounted only while open, so the typed word starts empty on every open. */
function OpenConfirm({ title, body, consequences, confirmLabel, cancelLabel, confirmWord, danger, busy, confirmDisabled, onConfirm, onCancel, submitOnEnter = true }: ConfirmSheetProps) {
  const { t } = useTranslation();
  const id = useId();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const needsWord = !!confirmWord?.trim();
  const canConfirm = !busy && !confirmDisabled && (!needsWord || typed.trim() === confirmWord!.trim());

  const confirm = () => {
    if (!canConfirm) return;
    setError(null);
    void (async () => {
      try {
        await onConfirm();
      } catch (err) {
        setError(err instanceof Error && err.message ? err.message : t('errors.generic'));
      }
    })();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    // The sheet is portaled, but React bubbles its submit to a <form> around the caller (Change password): stop it here.
    e.stopPropagation();
    if (submitOnEnter) confirm();
  };

  return (
    <Sheet
      open
      onClose={onCancel}
      // While the request runs, Esc, the backdrop and the close button wait, as Cancel does.
      dismissible={!busy}
      title={title}
      footer={
        <div className={styles.actions}>
          <button type="button" className={styles.cancel} onClick={onCancel} disabled={busy}>
            {cancelLabel ?? t('common.cancel')}
          </button>
          <button
            type={submitOnEnter ? 'submit' : 'button'}
            form={submitOnEnter ? id : undefined}
            onClick={submitOnEnter ? undefined : confirm}
            className={danger ? `${styles.confirm} ${styles.danger}` : styles.confirm}
            disabled={!canConfirm}
            aria-busy={busy || undefined}
          >
            {busy && <span className={styles.spinner} data-testid="confirm-spinner" aria-hidden="true" />}
            {confirmLabel}
          </button>
        </div>
      }
    >
      {/* Mounted before busy so screen readers announce the change. */}
      <span className={styles.visuallyHidden} role="status">{busy ? t('workspace.state.loading') : ''}</span>
      <form id={id} className={styles.form} onSubmit={submit}>
        {body && <div className={styles.text}>{body}</div>}
        {consequences && consequences.length > 0 && (
          <ul className={styles.consequences}>
            {consequences.map((c) => <li key={c}>{c}</li>)}
          </ul>
        )}
        {error && <p className={styles.error} role="alert">{error}</p>}
        {needsWord && (
          <div className={styles.field}>
            <label htmlFor={`${id}-word`} className={styles.label}>{t('typed_confirm.prompt', { word: confirmWord })}</label>
            <input
              id={`${id}-word`}
              className={styles.input}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              disabled={busy}
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
            />
          </div>
        )}
      </form>
    </Sheet>
  );
}
