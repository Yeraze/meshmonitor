/** The shell's devices, for pages inside it (the You page, the device Home). */
import { createContext, useContext } from 'react';
import type { ComposeDraftStore } from '../../contexts/composeDraftStore';
import type { WorkspaceSource } from './useWorkspaceSources';

export interface ShellDevices {
  sources: WorkspaceSource[];
  /** The device list is still on its first load: a page holds its empty state until it is false. */
  loading?: boolean;
  /** The device open in the URL, else the last one opened this session (in memory only), else null. */
  home: WorkspaceSource | null;
  /** Opens message search for the open device; null where the viewer cannot search it (Task 2.6). */
  openSearch?: (() => void) | null;
  /** Opens settings search (Task 5.4, ⌘,) with these words. */
  openSettingsSearch?: (query?: string) => void;
  /** Phone only: opens the device switcher, for a page that draws its own header (Task 2.8). */
  openSwitcher?: () => void;
  /**
   * Closes the 768–1023 px sidebar drawer. Following a link closes it already (the path changes); a page whose
   * action can land on the URL it is on (picking the open conversation) calls this.
   */
  closeDrawer?: () => void;
  /**
   * Overview › Messages' per-channel drafts. The page draws its phone and desktop composers in
   * different places, so they remount at the breakpoint; the shell outlives them and keeps the drafts.
   */
  overviewDrafts?: Map<string, ComposeDraftStore>;
}

export const ShellDevicesContext = createContext<ShellDevices>({ sources: [], home: null });

export const useShellDevices = () => useContext(ShellDevicesContext);
