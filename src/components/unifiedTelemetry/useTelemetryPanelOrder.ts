/**
 * The signed-in user's saved Unified Telemetry panel order (#6829), kept in
 * the server-side preference store (`/api/user/preferences`) so it follows
 * the user across browsers and both layouts. Anonymous viewers (and pages
 * rendered without an AuthProvider) get the default order and cannot save.
 */
import { useCallback, useMemo, useState } from 'react';
import { useAuth } from '../../contexts/AuthContext';
import { useUserPreferences } from '../../workspace/prefs/useUserPreferences';
import {
  EMPTY_TELEMETRY_PANEL_ORDER,
  TELEMETRY_PANEL_ORDER_KEY,
  parseTelemetryPanelOrder,
  type TelemetryPanelOrder,
} from '../../utils/telemetryPanelOrder';

/** useAuth, or null outside an AuthProvider (useAuth throws there; the hook is called either way). */
function useAuthIfProvided() {
  try {
    return useAuth();
  } catch {
    return null;
  }
}

export function useTelemetryPanelOrder(): {
  order: TelemetryPanelOrder;
  canSave: boolean;
  save(next: TelemetryPanelOrder): Promise<void>;
  saveFailed: boolean;
} {
  const auth = useAuthIfProvided();
  const user = auth?.authStatus?.authenticated ? auth.authStatus.user : null;
  const canSave = !!user && user.username !== 'anonymous';
  const { prefs, setPref } = useUserPreferences({ enabled: canSave });
  const stored = canSave ? prefs[TELEMETRY_PANEL_ORDER_KEY] : undefined;
  const order = useMemo(
    () => (stored === undefined ? EMPTY_TELEMETRY_PANEL_ORDER : parseTelemetryPanelOrder(stored)),
    [stored],
  );
  const [saveFailed, setSaveFailed] = useState(false);

  // Optimistic (useUserPreferences applies it at once and rolls back on failure).
  const save = useCallback(
    async (next: TelemetryPanelOrder) => {
      if (!canSave) return;
      try {
        await setPref(TELEMETRY_PANEL_ORDER_KEY, next);
        setSaveFailed(false);
      } catch {
        setSaveFailed(true);
      }
    },
    [canSave, setPref],
  );

  return { order, canSave, save, saveFailed };
}
