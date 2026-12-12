/**
 * The leave guard (Task 5.3, board 17-02's discard sheet): with radio edits
 * queued, a link that leaves this device's settings (another device on the
 * rail or switcher, Home, a tab) asks first, with today's words: Keep editing
 * stays put, Discard changes puts the edits back and follows the link.
 *
 * The app's router has no navigation blocker (it is not a data router), so the
 * guard marks the link click handled before the router sees it: the router's
 * Link then skips its navigation, while the link's own onClick still runs (the
 * phone switcher closes, so one sheet shows at a time, D9c). Discard changes
 * navigates to the link's path itself, as the link may be gone by then.
 * Reload, closing the tab and leaving the site ask through the browser's own
 * prompt (beforeunload) while the same edits are held, except for the app's
 * own reloads (logout, Data › Reset; appReload.ts). Classic's backend-version
 * reload (useHealth) still asks.
 * In-app Back asks too: while edits are held, the page on screen has a
 * placeholder entry (same URL) right on top of it, so Back lands on the real
 * entry at the same path and the frame stays mounted. If the entry before it
 * is outside what the edits guard (or unknown), the sheet asks: Keep editing
 * pushes the placeholder again, Discard changes goes back one more step. A
 * Back that stays inside goes through, and a Back that lands on an older
 * placeholder adopts it. Nothing is pushed while a push or a step back is on
 * its way. When the edits clear, or the guard unmounts with them (a dock that
 * hides), a placeholder still on top is popped. Entries are tracked by router
 * location key (BrowserRouter keeps no history index of its own to read, and
 * tests run under MemoryRouter).
 * shortcut: each settings page visited while edits are held adds one history
 * entry, an entry seen before the guard mounted counts as unknown (Back from
 * there asks), and code that navigates without a link is not caught; upgrade
 * to useBlocker if the app moves to a data router.
 *
 * A page's own unsaved edits (`pending`: a channel's draft, Task 5.5) ask the
 * same way before a link leaves that page, and are listed with the queue.
 */
import { useEffect, useRef, useState } from 'react';
import { useHref, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { UiIcon } from '../../components/icons';
import ConfirmSheet from '../patterns/ConfirmSheet';
import { categoryById } from './categories';
import { useRadioSaveQueue } from './useRadioSaveQueue';
import { isAppReload } from './appReload';
import type { PendingEdit } from './settingsDock';
import styles from './RadioSaveBar.module.css';

export default function LeaveGuard({ base, pending }: { base: string; pending?: PendingEdit | null }) {
  const { t } = useTranslation();
  const q = useRadioSaveQueue();
  const navigate = useNavigate();
  const baseHref = useHref(base);
  // The router's basename, which the link's href carries and navigate() adds back.
  const basename = baseHref.endsWith(base) ? baseHref.slice(0, baseHref.length - base.length) : '';
  // Where the link goes (or Back: one more step back), and whether it also leaves the device's settings (which drops the queue).
  const [target, setTarget] = useState<{ path: string; out: boolean; back?: boolean } | null>(null);
  const queued = !!q && q.queue.length > 0;
  const active = queued || !!pending;
  const pendingHref = pending ? basename + pending.scope : null;

  // The entries seen since the guard mounted, by location key; `guard` is the placeholder's position.
  const location = useLocation();
  const navigationType = useNavigationType();
  const seen = useRef({
    stack: [] as { key: string; path: string }[],
    pos: -1,
    // The position of the placeholder on top of the current page (it protects that page only while guard === pos).
    guard: null as number | null,
    // Every placeholder this guard pushed, so a Back that lands on an older one adopts it instead of pushing another.
    placeholders: new Set<string>(),
    lastKey: '',
    // A placeholder push, or a step back, is on its way: nothing is pushed until it lands.
    pushing: false,
    popping: false,
    // The sheet is asking about a Back (set at once, before the target state lands).
    asking: false,
  });
  const pushPlaceholder = () => {
    seen.current.pushing = true;
    void navigate(location.pathname + location.search + location.hash, { state: location.state });
  };
  const stepBack = () => {
    seen.current.guard = null;
    seen.current.popping = true;
    void navigate(-1);
  };

  useEffect(() => {
    const h = seen.current;
    if (h.lastKey === location.key) return;
    h.lastKey = location.key;
    const entry = { key: location.key, path: location.pathname };
    const from = h.pos;
    const guardBefore = h.guard;
    if (from < 0) {
      h.stack = [entry];
      h.pos = 0;
    } else if (navigationType === 'PUSH') {
      h.stack = [...h.stack.slice(0, from + 1), entry];
      h.pos = from + 1;
      if (h.pushing) {
        h.placeholders.add(location.key);
        h.guard = h.pos;
      }
    } else if (navigationType === 'REPLACE') {
      h.stack[from] = entry;
    } else {
      h.pos = h.stack.findIndex((e) => e.key === location.key);
      if (h.pos < 0) {
        h.stack = [entry];
        h.pos = 0;
      }
      h.guard = h.placeholders.has(location.key) ? h.pos : null;
      h.popping = false;
    }
    h.pushing = false;
    // Back off the placeholder onto its page: where was it going, one entry further back?
    if (navigationType !== 'POP' || !active || guardBefore === null || from !== guardBefore || h.pos !== guardBefore - 1) return;
    const dest = h.stack[h.pos - 1]?.path;
    const inside = (href: string) => dest !== undefined && (dest === href || dest.startsWith(`${href}/`));
    const out = !inside(base);
    if (!(out && queued) && !(pending && !inside(pending.scope))) {
      h.guard = null;
      h.popping = true;
      void navigate(-1);
      return;
    }
    h.asking = true;
    setTarget({ path: '', out, back: true });
  }, [location.key, location.pathname, navigationType, active, queued, pending, base, navigate]);

  useEffect(() => {
    const h = seen.current;
    // While edits are held, the page on screen always has a placeholder right on top of it.
    if (active && h.guard !== h.pos && !h.pushing && !h.popping && !h.asking && !target) pushPlaceholder();
    if (!active && h.guard !== null) {
      const onIt = h.pos === h.guard;
      h.guard = null;
      if (onIt) void navigate(-1);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- #6365 pushPlaceholder reads the location of this render; re-run per entry, not per render
  }, [active, location.key, target, navigate]);

  // Unmounted with the placeholder still on top (a guard mounted only while its edits exist): pop it.
  // navigate changes with every pathname, so the unmount reads the latest from a ref and the effect runs once.
  const navigateRef = useRef(navigate);
  navigateRef.current = navigate;
  useEffect(() => {
    const h = seen.current;
    return () => {
      if (h.guard === null || h.guard !== h.pos) return;
      // Only when the browser says the placeholder is the current entry (BrowserRouter keeps its key in history.state):
      // a navigation that unmounts the guard lands before this runs, and the guard never saw it.
      const current = (window.history.state as { key?: unknown } | null)?.key;
      if (typeof current === 'string' && current === h.stack[h.guard]?.key) void navigateRef.current(-1);
    };
  }, []);

  useEffect(() => {
    if (!active) return;
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      // shortcut: a link's router state (e.g. a DM row's focus) is not carried by Discard changes; carry it if a guarded link needs it.
      if (!a || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
      const url = new URL(a.href, window.location.href);
      if (url.origin !== window.location.origin) return;
      const inside = (href: string) => url.pathname === href || url.pathname.startsWith(`${href}/`);
      const out = !inside(baseHref);
      if (!(out && queued) && !(pendingHref && !inside(pendingHref))) return;
      e.preventDefault();
      const path = url.pathname.startsWith(basename) ? url.pathname.slice(basename.length) || '/' : url.pathname;
      setTarget({ path: path + url.search + url.hash, out });
    };
    // Capture, so the click is marked handled before the router's Link sees it.
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [active, queued, pendingHref, baseHref, basename]);

  useEffect(() => {
    if (!active) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      // The app's own reloads (logout, Data › Reset) are the person's choice: no prompt.
      if (isAppReload()) return;
      e.preventDefault();
      e.returnValue = ''; // older browsers show the prompt only when this is set
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [active]);

  // A MeshCore target (Task 7.3) has no radio queue, only its page's own edits.
  if (!q && !pending) return null;
  const discard = () => {
    setTarget(null);
    if (target?.out) q?.discard();
    pending?.discard();
    const h = seen.current;
    h.asking = false;
    if (target?.back) {
      stepBack();
      return;
    }
    // A link followed from the placeholder takes its place in history.
    const onPlaceholder = h.guard !== null && h.pos === h.guard;
    h.guard = null;
    if (target) void navigate(target.path, { replace: onPlaceholder });
  };
  const keepEditing = () => {
    seen.current.asking = false;
    setTarget(null);
    if (target?.back) pushPlaceholder();
  };
  const cards = [
    ...(target?.out && q
      ? q.queue.map((e, i) => ({ key: `${i}:${e.section}`, title: e.where ?? t(categoryById(e.categoryId)?.labelKey ?? e.categoryId), changes: e.changes.map((c) => c.label), note: undefined }))
      : []),
    ...(pending ? [{ key: 'pending', title: pending.title, changes: pending.changes, note: pending.note }] : []),
  ];

  return <DiscardChangesSheet open={target !== null && active} cards={cards} onDiscard={discard} onCancel={keepEditing} />;
}

export interface DiscardCard {
  key: string;
  title: string;
  changes: string[];
  note?: string;
}

/** The guard's sheet, with today's words; also asked before a settings target switch drops a remote node's edits (Task 5.9). */
export function DiscardChangesSheet({ open, cards, onDiscard, onCancel }: { open: boolean; cards: DiscardCard[]; onDiscard(): void; onCancel(): void }) {
  const { t, i18n } = useTranslation();
  const list = (labels: string[]) => new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(labels);
  return (
    <ConfirmSheet
      submitOnEnter={false}
      open={open}
      title={
        <span className={styles.guardTitle}>
          <UiIcon name="alert" size={22} className={styles.guardIcon} />
          {t('config_item_card.discard_title')}
        </span>
      }
      body={
        <>
          <p className={styles.guardText}>{t('config_item_card.discard_message')}</p>
          {cards.map((c) => (
            <div key={c.key} className={styles.guardCard}>
              <p className={styles.guardName}>
                <strong>{c.title}</strong>
                {!c.note && <span className={styles.tag}>{t('workspace.settings.review.changes', { count: c.changes.length })}</span>}
              </p>
              <p className={styles.guardFields}>{c.note ?? t('workspace.settings.review.not_saved', { fields: list(c.changes) })}</p>
            </div>
          ))}
        </>
      }
      confirmLabel={t('config_item_card.discard_confirm')}
      cancelLabel={t('config_item_card.keep_editing')}
      danger
      onConfirm={onDiscard}
      onCancel={onCancel}
    />
  );
}
