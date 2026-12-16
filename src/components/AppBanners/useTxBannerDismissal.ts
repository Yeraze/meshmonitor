import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * localStorage key prefix for a dismissed Transmit Disabled banner (#6845),
 * one key per source. The value is `'1'`; the key is removed when TX comes
 * back on, so the banner returns if TX goes off again later.
 */
export const DISMISSED_TX_BANNER_KEY_PREFIX = 'meshmonitor_dismissed_tx_banner:';

/** Key suffix for the legacy single-source view, which has no source id. */
const NO_SOURCE = 'default';

export function txBannerStorageKey(sourceId: string | null | undefined): string {
  return DISMISSED_TX_BANNER_KEY_PREFIX + (sourceId || NO_SOURCE);
}

function readStored(key: string): boolean {
  try {
    return localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function writeStored(key: string, dismissed: boolean): void {
  try {
    if (dismissed) localStorage.setItem(key, '1');
    else localStorage.removeItem(key);
  } catch {
    // Storage unavailable: the session state below still applies.
  }
}

export interface TxBannerDismissal {
  /** True when the user hid the TX banner for this source. */
  dismissed: boolean;
  /** Hide the banner for this source. */
  dismiss: () => void;
  /** Show the banner again (the header chip calls this). */
  restore: () => void;
}

/**
 * Per-source dismissal of the Transmit Disabled banner (#6845).
 *
 * `txOff` is whether the TX banner would show. The dismissal belongs to one
 * TX-off spell: when this hook sees `txOff` go from true to false for the same
 * source, it clears the dismissal. It never clears on a source switch or on
 * the first render, where `txOff` reads false until the status query loads.
 */
export function useTxBannerDismissal(sourceId: string | null | undefined, txOff: boolean): TxBannerDismissal {
  const key = txBannerStorageKey(sourceId);
  // Choices made this session, by key; storage covers earlier sessions and
  // stands in when storage throws.
  const [session, setSession] = useState<ReadonlyMap<string, boolean>>(() => new Map());
  const dismissed = session.get(key) ?? readStored(key);

  const set = useCallback(
    (value: boolean) => {
      writeStored(key, value);
      setSession(prev => new Map(prev).set(key, value));
    },
    [key],
  );

  const prev = useRef<{ key: string; txOff: boolean } | null>(null);
  useEffect(() => {
    const last = prev.current;
    prev.current = { key, txOff };
    if (last && last.key === key && last.txOff && !txOff) set(false);
  }, [key, txOff, set]);

  const dismiss = useCallback(() => set(true), [set]);
  const restore = useCallback(() => set(false), [set]);
  return { dismissed, dismiss, restore };
}

/** i18n keys for the TX banner: the full text and the one-line phone text. */
export function txBannerTextKeys(isTxDisabled: boolean, isMeshCore: boolean): { full: string; short: string } {
  if (!isTxDisabled) return { full: 'banners.tx_disabled_udp_relay', short: 'banners.tx_disabled_udp_relay_short' };
  return isMeshCore
    ? { full: 'banners.receive_only_meshcore', short: 'banners.receive_only_meshcore_short' }
    : { full: 'banners.tx_disabled', short: 'banners.tx_disabled_short' };
}
