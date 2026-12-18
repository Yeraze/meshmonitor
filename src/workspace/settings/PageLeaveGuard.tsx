/**
 * A settings page's own leave guard where there is no radio frame (a broker or
 * a bridge): the frame holds the dock and the guard on a radio, so there this
 * draws only the page. Elsewhere it provides a dock for the page's drafts
 * (`usePendingEdit`) and a LeaveGuard over this device's settings.
 */
import { useContext, useMemo, type ReactNode } from 'react';
import LeaveGuard from './LeaveGuard';
import { SettingsDockContext, usePendingEdits, type SettingsDock } from './settingsDock';

export default function PageLeaveGuard({ sourceId, children }: { sourceId: string | null | undefined; children: ReactNode }) {
  const frameDock = useContext(SettingsDockContext);
  const [pending, addPending] = usePendingEdits();
  const ownDock = useMemo<SettingsDock>(() => ({ claim: () => () => {}, addPending }), [addPending]);
  if (frameDock || !sourceId) return <>{children}</>;
  return (
    <SettingsDockContext.Provider value={ownDock}>
      {children}
      <LeaveGuard base={`/source/${encodeURIComponent(sourceId)}/settings`} pending={pending} />
    </SettingsDockContext.Provider>
  );
}
