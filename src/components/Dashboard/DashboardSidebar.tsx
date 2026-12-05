/**
 * DashboardSidebar — lists source cards with status, node counts, and admin kebab menu.
 */

import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import {
  DndContext,
  closestCenter,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  DragEndEvent,
} from '@dnd-kit/core';
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { DashboardSource, SourceStatus, SourceForwardingStatus, UnifiedStatus } from '../../hooks/useDashboardData';
import { UNIFIED_SOURCE_ID } from '../../hooks/useDashboardData';
import { useAuth } from '../../contexts/AuthContext';
import { UiIcon, type UiIconName } from '../icons';
import { DRAG_HANDLE_TOUCH_STYLE } from '../dragHandleStyle';
import SidebarFooter from '../SidebarFooter';
import { MarkAllReadButton } from '../messages/MarkAllReadButton';
import styles from './DashboardSidebar.module.css';
import MqttProxyWarning from './MqttProxyWarning';
import { isAnyMeshCoreSourceType } from '../../utils/nodeTypeCategory';
import { getMqttDirection, resolveBridgeMode, type MqttDirection } from '../../utils/mqttDirection';
import { warningsForSource, type MqttOverlapWarning } from '../../utils/mqttOverlap';
import { describeOverlapWarning } from '../MQTT/mqttOverlapText';
import type { TranslateFn } from '../../types/translate';

// Narrow, LOCAL slices of `source.config` / the status poll for the compact
// Analyzer Observer badge (#5014 Phase 2 WP3 §4.9) — not imports of a
// server-side type, since both cross the client/server boundary as plain
// JSON (same pattern as MeshCoreObserverSection's ObserverSourceStatusSlice).
interface ObserverCardConfig {
  observer?: {
    enabled?: boolean;
    brokers?: unknown[];
    brokerUrl?: string;
    /**
     * Sent in place of the broker list to a viewer who may not see the hosts.
     * Absent for admins, who get the list itself.
     */
    brokerCount?: number;
  };
}
interface ObserverCardStatus {
  observer?: {
    connected?: boolean;
    brokers?: Array<{ connected: boolean }>;
  };
}

// Every sidebar navigation link renders an icon before its label (issue #4395).
// The global `.dashboard-sidebar-link` rule carries the colour and typography;
// the CSS-module class adds the flex layout that aligns the glyph with the text.
const SIDEBAR_LINK_CLASS =
  `dashboard-sidebar-link dashboard-sidebar-link--active ${styles.linkWithIcon}`;

// Persisted, user-resizable sidebar width (issue #3356). The width is stored
// in localStorage so it survives reloads; min/max bounds keep the layout from
// breaking (too narrow to read names, or wide enough to crowd out the map).
const SIDEBAR_WIDTH_KEY = 'dashboard-sidebar-width';
const SIDEBAR_MIN_WIDTH = 200;
const SIDEBAR_MAX_WIDTH = 480;
const SIDEBAR_DEFAULT_WIDTH = 240;

const clampSidebarWidth = (w: number): number =>
  Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, w));

function loadSidebarWidth(): number {
  if (typeof window === 'undefined') return SIDEBAR_DEFAULT_WIDTH;
  try {
    const raw = window.localStorage.getItem(SIDEBAR_WIDTH_KEY);
    const parsed = raw != null ? Number(raw) : NaN;
    return Number.isFinite(parsed) ? clampSidebarWidth(parsed) : SIDEBAR_DEFAULT_WIDTH;
  } catch {
    // localStorage can throw in private-mode / sandboxed contexts.
    return SIDEBAR_DEFAULT_WIDTH;
  }
}

interface DashboardSidebarProps {
  sources: DashboardSource[];
  statusMap: Map<string, SourceStatus | null>;
  /**
   * Aggregate status from /api/unified/status. When present, drives the
   * Unified card's connection dot. Reachable for unauthenticated viewers,
   * unlike the per-source statusMap which is gated by `sources:read`.
   */
  unifiedStatus?: UnifiedStatus | null;
  nodeCounts: Map<string, number>;
  selectedSourceId: string | null;
  onSelectSource: (id: string) => void;
  isAdmin: boolean;
  isAuthenticated: boolean;
  onAddSource: () => void;
  onEditSource: (id: string) => void;
  onToggleSource: (id: string, enabled: boolean) => void;
  onDeleteSource: (id: string) => void;
  /** Called when user clicks Connect on a source with autoConnect=false (issue #2773). */
  onConnectSource?: (id: string) => void;
  /** Called when user clicks Disconnect (kebab) on a source with autoConnect=false. */
  onDisconnectSource?: (id: string) => void;
  /** Called when user clicks Prune Outside ROI (kebab) on an mqtt_bridge with a geo bbox. */
  onPruneOutsideRoi?: (id: string) => void;
  /** Called when user clicks Resync (kebab) on a connected meshtastic_tcp source (#3122). */
  onResyncSource?: (id: string) => void;
  /**
   * Flip a source's Message Forwarding master switch from the FWD pill
   * (#5537). Omit to render the pill read-only.
   */
  onToggleForwarding?: (id: string, enabled: boolean) => Promise<void> | void;
  /** Source IDs currently awaiting a /connect POST — used to show "Connecting..." feedback. */
  connectingIds?: Set<string>;
  /**
   * Called when an admin drag-reorders the source list (issue #3338).
   * Receives the new ordering of real (non-unified) source IDs. When omitted
   * — or when the viewer lacks `sources:write` — cards render without drag
   * handles and the list stays read-only.
   */
  onReorderSources?: (orderedIds: string[]) => void;
  /**
   * Unread DM count per source id for the badge (#5124). Owned by
   * DashboardPage, which holds the query and the user's toggle — this stays a
   * presentational component, like every other datum it receives.
   * Undefined = indicator off or not loaded; a source absent from the map has
   * no badge (the server omits what the caller may not read).
   */
  unreadBySource?: { [sourceId: string]: { directMessages: number; channelReplies?: number } };
  /** Current value of the per-user unread-indicator preference (#5124). */
  unreadIndicatorEnabled?: boolean;
  /** #5254: badge also counts channel replies/tapbacks to the source's own messages. */
  unreadIncludeReplies?: boolean;
  /** Toggle that preference. Omit to hide the control. */
  onToggleUnreadIncludeReplies?: (value: boolean) => void;
  /** Toggle the preference from the sidebar header (#5124). Omit to hide the control. */
  onToggleUnreadIndicator?: (value: boolean) => void;
  /**
   * Clear every source's unread DM badge at once (#5197). Omit to hide the
   * control. Rendered only when something is actually unread, so it does not
   * occupy the header on the common empty case.
   */
  onMarkAllDmsRead?: () => void;
  /** True while the bulk clear is in flight, to disable the control (#5197). */
  markAllDmsReadPending?: boolean;
  /** Mobile drawer state — on desktop the sidebar is always visible. */
  mobileOpen?: boolean;
  /** Called to close the drawer on mobile (after selecting a source or tapping backdrop). */
  onMobileClose?: () => void;
  /** Opens the News popup when the footer news button is clicked. */
  onNewsClick?: () => void;
  /**
   * MQTT overlap / loop warnings (#5794 Phase 3), already filtered by the
   * server to sources this viewer may read. Omit to draw no warning badges.
   */
  mqttOverlapWarnings?: readonly MqttOverlapWarning[];
}

/**
 * Build the per-source mesh-activity badge shown beside the link-state badge.
 *
 * The link-state badge ("Connected"/"Connecting"/...) only reflects the
 * MeshMonitor↔gateway TCP/serial link. Users on issue #2883 found that
 * misleading because a gateway can be "Connected" while every mesh node it
 * has heard is now stale. This badge complements link state with mesh
 * liveness — total nodes vs. nodes heard in the last ~2h — colored by ratio
 * so a glance tells you how lively the source is right now.
 *
 * Returns `null` when there's nothing useful to show (no nodes ever heard,
 * server didn't include the count, or the source isn't enabled).
 */
function getActivityBadge(
  total: number,
  active: number | undefined,
  t: TranslateFn,
): { count: string; window: string; tone: 'live' | 'partial' | 'idle'; title: string } | null {
  if (active === undefined || total <= 0) return null;
  // Live = >50% of heard nodes still active; partial = some but minority;
  // idle = none heard recently. Picking a ratio rather than absolute count
  // keeps small (<5 node) sources from constantly flipping to "idle" while
  // still flagging large fleets where most nodes have gone quiet.
  const tone: 'live' | 'partial' | 'idle' =
    active === 0 ? 'idle' : active * 2 >= total ? 'live' : 'partial';
  return {
    // #5344: name the fixed 2h window in the visible text and say it is not a
    // filter, so users don't hunt for the control that sets it. The count and
    // the "active · 2h" role label render as separate spans so the label can
    // sit quieter than the numbers.
    count: t('source.node_activity_count', { active, total }),
    window: t('source.node_activity_window'),
    tone,
    title: t('source.node_activity_recent_title', { active, total }),
  };
}

function getStatusInfo(
  source: DashboardSource,
  status: SourceStatus | null | undefined,
  t: (key: string) => string,
): { dotClass: string; label: string } {
  if (!source.enabled) {
    return { dotClass: 'disabled', label: t('source.status_disabled') };
  }
  const autoConnectDisabled = (source.config as any)?.autoConnect === false;
  if (autoConnectDisabled && (!status || !status.connected)) {
    // autoConnect=false → source is enabled but manager isn't running until the
    // user explicitly connects (issue #2773). Show a distinct "idle" state
    // instead of a misleading "connecting" dot.
    return { dotClass: 'disabled', label: t('source.status_idle') };
  }
  if (!status) {
    return { dotClass: 'disconnected', label: t('source.status_connecting') };
  }
  if (status.authStopped && !status.connected) {
    // The broker kept rejecting the login and the source gave up (#5596).
    // "Connecting" would be a lie: nothing is retrying.
    return { dotClass: 'disconnected', label: t('source.status_auth_stopped') };
  }
  if (status.evictionStopped && !status.connected) {
    // An MQTT bridge the broker kept evicting gave up (#5893). Nothing retries.
    return { dotClass: 'disconnected', label: t('source.status_eviction_stopped') };
  }
  if (status.connected) {
    return { dotClass: 'connected', label: t('source.status_connected') };
  }
  return { dotClass: 'connecting', label: t('source.status_connecting') };
}

/**
 * FWD pill on a source card (#5537): the source's Message Forwarding master
 * switch and its active rule count. Rides the already-polled status payload
 * (`status.forwarding`, present only when the source has rules and the caller
 * may read them). Clickable only with per-source `automation` write.
 */
const ForwardingPill: React.FC<{
  sourceId: string;
  forwarding: SourceForwardingStatus;
  onToggle?: (id: string, enabled: boolean) => Promise<void> | void;
}> = ({ sourceId, forwarding, onToggle }) => {
  const { t } = useTranslation();
  const [pending, setPending] = useState(false);
  const { enabled, ruleCount, activeRuleCount } = forwarding;
  const interactive = forwarding.canWrite && typeof onToggle === 'function';
  const vars = { active: activeRuleCount, total: ruleCount };
  const title = interactive
    ? enabled
      ? t('forwarding.pill_title_on', 'Forwarding on: {{active}} of {{total}} rules active. Click to turn off.', vars)
      : t('forwarding.pill_title_off', 'Forwarding off ({{total}} rules). Click to turn on.', vars)
    : enabled
      ? t('forwarding.pill_title_on_readonly', 'Forwarding on: {{active}} of {{total}} rules active.', vars)
      : t('forwarding.pill_title_off_readonly', 'Forwarding off ({{total}} rules).', vars);
  const label = t('forwarding.pill_label', 'FWD');
  return (
    <button
      type="button"
      className={`dashboard-source-card-badge ${styles.fwdPill} ${enabled ? styles.fwdOn : styles.fwdOff}`}
      title={title}
      aria-label={title}
      aria-pressed={enabled}
      disabled={!interactive || pending}
      data-testid={`fwd-pill-${sourceId}`}
      // The card itself is a button: keep clicks and keys on the pill.
      onKeyDown={(e) => e.stopPropagation()}
      onClick={async (e) => {
        e.stopPropagation();
        if (!interactive || pending) return;
        setPending(true);
        try {
          await onToggle!(sourceId, !enabled);
        } finally {
          setPending(false);
        }
      }}
    >
      <UiIcon name={enabled ? 'statusOn' : 'statusOff'} size={12} />{' '}
      {enabled ? `${label} ${activeRuleCount}` : `${label} ${t('forwarding.pill_off', 'off')}`}
    </button>
  );
};

/** Icon and default English tooltip for the direction badge (#5794); en.json holds the same text. */
const MQTT_DIRECTION_TEXT: Record<MqttDirection, { icon: UiIconName; title: string }> = {
  monitor: {
    icon: 'mqttMonitor',
    title: 'Monitor only: receives and stores MQTT traffic. Nothing it receives goes to your nodes or the air.',
  },
  uplink: {
    icon: 'mqttUplink',
    title: 'Uplink: publishes local traffic to the upstream server. Nothing comes back to your nodes.',
  },
  downlink: {
    icon: 'mqttDownlink',
    title:
      'Downlink: hands upstream traffic to your local nodes. A node transmits it only on channels with Downlink Enabled.',
  },
  both: {
    icon: 'mqttUplinkDownlink',
    title:
      'Uplink and downlink: publishes local traffic upstream and hands upstream traffic to your local nodes. A node transmits it only on channels with Downlink Enabled.',
  },
  local: {
    icon: 'mqttLocal',
    title: 'Local only: relays between the nodes and clients connected to this broker. No bridge links it to an upstream server.',
  },
  client_proxy: {
    icon: 'mqttClientProxy',
    title:
      "Client proxy: this node's MQTT traffic goes through a MeshMonitor broker or bridge. The node transmits broker traffic only on channels with Downlink Enabled.",
  },
};

interface KebabMenuProps {
  sourceId: string;
  sourceEnabled: boolean;
  /** When true, render a "Disconnect" item (manager running + autoConnect=false). */
  canDisconnect?: boolean;
  /** When true, render a "Prune Outside ROI" item (mqtt_bridge with a geo bbox). */
  canPruneOutsideRoi?: boolean;
  /** When true, render a "Resync" item (meshtastic_tcp source currently connected). */
  canResync?: boolean;
  onEdit: (id: string) => void;
  onToggle: (id: string, enabled: boolean) => void;
  onDelete: (id: string) => void;
  onDisconnect?: (id: string) => void;
  onPruneOutsideRoi?: (id: string) => void;
  onResync?: (id: string) => void;
}

const KebabMenu: React.FC<KebabMenuProps> = ({
  sourceId,
  sourceEnabled,
  canDisconnect,
  canPruneOutsideRoi,
  canResync,
  onEdit,
  onToggle,
  onDelete,
  onDisconnect,
  onPruneOutsideRoi,
  onResync,
}) => {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    function handleClickOutside(e: MouseEvent) {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [open]);

  return (
    <div ref={menuRef} style={{ position: 'relative' }}>
      <button
        className="dashboard-kebab-btn"
        aria-label={t('source.options')}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        <UiIcon name="more" size={16} />
      </button>
      {open && (
        <div className="dashboard-kebab-menu">
          <button
            className="dashboard-kebab-item"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onEdit(sourceId);
            }}
          >
            {t('source.kebab.edit')}
          </button>
          <button
            className="dashboard-kebab-item"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onToggle(sourceId, !sourceEnabled);
            }}
          >
            {sourceEnabled ? t('source.kebab.disable') : t('source.kebab.enable')}
          </button>
          {canDisconnect && onDisconnect && (
            <button
              className="dashboard-kebab-item"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onDisconnect(sourceId);
              }}
            >
              {t('source.kebab.disconnect')}
            </button>
          )}
          {canPruneOutsideRoi && onPruneOutsideRoi && (
            <button
              className="dashboard-kebab-item"
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onPruneOutsideRoi(sourceId);
              }}
            >
              {t('source.kebab.prune_outside_roi')}
            </button>
          )}
          {canResync && onResync && (
            <button
              className="dashboard-kebab-item"
              title={t('source.kebab.resync_help', 'Force a fresh config/NodeDB sync from the device. Respects a 30s cooldown.')}
              onClick={(e) => {
                e.stopPropagation();
                setOpen(false);
                onResync(sourceId);
              }}
            >
              {t('source.kebab.resync', 'Resync')}
            </button>
          )}
          <button
            className="dashboard-kebab-item danger"
            onClick={(e) => {
              e.stopPropagation();
              setOpen(false);
              onDelete(sourceId);
            }}
          >
            {t('source.kebab.delete')}
          </button>
        </div>
      )}
    </div>
  );
};

/**
 * Wraps a source card with a drag handle so the list can be reordered
 * (issue #3338). Mirrors SortableChannelCard in ChannelsConfigSection — the
 * handle (and only the handle) carries the drag listeners, so clicking the
 * card body still selects the source. The handle stops click propagation so a
 * mis-click on the grip doesn't navigate.
 */
const SortableSourceCard: React.FC<{
  id: string;
  children: React.ReactNode;
}> = ({ id, children }) => {
  const {
    attributes,
    listeners,
    setNodeRef,
    setActivatorNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id });

  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.8 : 1,
    zIndex: isDragging ? 10 : 'auto',
    position: 'relative',
    display: 'flex',
    alignItems: 'stretch',
  };

  return (
    <div ref={setNodeRef} style={style} {...attributes}>
      <div
        ref={setActivatorNodeRef}
        {...listeners}
        onClick={(e) => e.stopPropagation()}
        title="Drag to reorder"
        data-testid="dashboard-source-drag-handle"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          width: '1.4rem',
          marginLeft: '8px',
          cursor: isDragging ? 'grabbing' : 'grab',
          color: isDragging ? 'var(--color-accent)' : 'var(--color-text-disabled)',
          flexShrink: 0,
          // #5233: this handle already had `touch-action: none`, so dragging
          // worked here — but the bare glyph was still selectable text, so a
          // long-press could raise the iOS selection callout over it.
          ...DRAG_HANDLE_TOUCH_STYLE,
        }}
      >
        <UiIcon name="dragHandle" size={17} />
      </div>
      <div style={{ flex: 1, minWidth: 0 }}>{children}</div>
    </div>
  );
};

const DashboardSidebar: React.FC<DashboardSidebarProps> = ({
  sources,
  statusMap,
  unifiedStatus,
  nodeCounts,
  selectedSourceId,
  onSelectSource,
  isAdmin,
  isAuthenticated,
  onAddSource,
  onEditSource,
  onToggleSource,
  onDeleteSource,
  onConnectSource,
  onDisconnectSource,
  onPruneOutsideRoi,
  onResyncSource,
  onToggleForwarding,
  connectingIds,
  mobileOpen = false,
  onMobileClose,
  onNewsClick,
  onReorderSources,
  unreadBySource,
  unreadIndicatorEnabled = true,
  onToggleUnreadIndicator,
  unreadIncludeReplies = false,
  onToggleUnreadIncludeReplies,
  onMarkAllDmsRead,
  markAllDmsReadPending = false,
  mqttOverlapWarnings,
}) => {
  const navigate = useNavigate();
  const { t } = useTranslation();

  // PR-C: kebab visibility (Prune Outside ROI in particular) is gated by
  // per-source `sources:write` rather than the legacy global `isAdmin` prop.
  // Admin short-circuit lives inside hasPermission, so existing admin users
  // still see the menu on every source they have a row for.
  const { hasPermission } = useAuth();

  // #5197: total across every source the server chose to report. Drives both
  // whether the bulk-clear control appears at all and whether it confirms
  // first.
  const totalUnreadDms = React.useMemo(
    () => Object.values(unreadBySource ?? {}).reduce(
      (sum, v) => sum + (v?.directMessages ?? 0) + (v?.channelReplies ?? 0),
      0,
    ),
    [unreadBySource],
  );

  // On mobile, wrap source selection so the drawer auto-closes after tap.
  const handleSelectSource = (id: string) => {
    onSelectSource(id);
    onMobileClose?.();
  };

  // Drag-to-reorder is admin-only and global (issue #3338). The order column
  // lives server-side; hasPermission('sources','write') without a sourceId is
  // the global-admin check that matches the Add/Edit/Delete gating above.
  const canReorder =
    typeof onReorderSources === 'function' && hasPermission('sources', 'write');

  // Edit mode (issue #3355): drag handles are hidden by default and only
  // appear once the admin explicitly enters edit mode, so the sidebar stays
  // uncluttered for the common case of never reordering. Dragging is live only
  // while BOTH the viewer can reorder AND edit mode is on.
  const [editMode, setEditMode] = useState(false);
  const isReordering = canReorder && editMode;

  // Resizable sidebar (issue #3356). Width lives in component state, is applied
  // to the <aside> via a CSS custom property, and is persisted to localStorage.
  const [sidebarWidth, setSidebarWidth] = useState<number>(loadSidebarWidth);
  // Latest width during a drag, read by the pointerup persist step without
  // re-binding the window listeners on every move.
  const widthRef = useRef(sidebarWidth);
  widthRef.current = sidebarWidth;
  const resizeStartRef = useRef<{ startX: number; startWidth: number } | null>(null);

  const persistSidebarWidth = useCallback((w: number) => {
    try {
      window.localStorage.setItem(SIDEBAR_WIDTH_KEY, String(w));
    } catch {
      // Ignore localStorage write failures (private mode / quota).
    }
  }, []);

  const handleResizeMove = useCallback((e: PointerEvent) => {
    const start = resizeStartRef.current;
    if (!start) return;
    setSidebarWidth(clampSidebarWidth(start.startWidth + (e.clientX - start.startX)));
  }, []);

  const handleResizeEnd = useCallback(() => {
    resizeStartRef.current = null;
    window.removeEventListener('pointermove', handleResizeMove);
    window.removeEventListener('pointerup', handleResizeEnd);
    document.body.style.removeProperty('cursor');
    document.body.style.removeProperty('user-select');
    persistSidebarWidth(widthRef.current);
  }, [handleResizeMove, persistSidebarWidth]);

  const handleResizeStart = useCallback(
    (e: React.PointerEvent) => {
      e.preventDefault();
      resizeStartRef.current = { startX: e.clientX, startWidth: widthRef.current };
      window.addEventListener('pointermove', handleResizeMove);
      window.addEventListener('pointerup', handleResizeEnd);
      // Lock the cursor + disable text selection globally for the whole drag,
      // not just over the 5px handle the pointer may slip off.
      document.body.style.cursor = 'col-resize';
      document.body.style.userSelect = 'none';
    },
    [handleResizeMove, handleResizeEnd],
  );

  // Keyboard resize for accessibility — the handle is focusable and responds
  // to arrow keys in 16px steps.
  const handleResizeKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setSidebarWidth((w) => {
        const next = clampSidebarWidth(w - 16);
        persistSidebarWidth(next);
        return next;
      });
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      setSidebarWidth((w) => {
        const next = clampSidebarWidth(w + 16);
        persistSidebarWidth(next);
        return next;
      });
    }
  }, [persistSidebarWidth]);

  // Tidy up the window listeners if the sidebar unmounts mid-drag.
  useEffect(() => () => {
    window.removeEventListener('pointermove', handleResizeMove);
    window.removeEventListener('pointerup', handleResizeEnd);
  }, [handleResizeMove, handleResizeEnd]);

  const sensors = useSensors(
    // 5px activation distance so a plain click on the grip still falls through
    // to the card's selection handler (matches the channel-reorder sensor).
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  );

  // The Unified virtual source is pinned at the top of the list and is not
  // reorderable — only real backing sources participate in the drag context.
  const reorderableIds = sources
    .filter((s) => s.id !== UNIFIED_SOURCE_ID)
    .map((s) => s.id);

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIndex = reorderableIds.indexOf(active.id as string);
    const newIndex = reorderableIds.indexOf(over.id as string);
    if (oldIndex < 0 || newIndex < 0) return;
    onReorderSources?.(arrayMove(reorderableIds, oldIndex, newIndex));
  };

  return (
    <>
      {/* Mobile backdrop — only rendered (via CSS) on small screens when open. */}
      <div
        className={`dashboard-sidebar-backdrop${mobileOpen ? ' open' : ''}`}
        onClick={onMobileClose}
        aria-hidden="true"
      />
      <aside
        className={`dashboard-sidebar${mobileOpen ? ' mobile-open' : ''}`}
        style={{ '--dashboard-sidebar-width': `${sidebarWidth}px` } as React.CSSProperties}
      >
      <div className="dashboard-sidebar-header">
        {t('source.header')}
        {isAdmin && (
          <button
            className="dashboard-add-source-btn"
            style={{ marginLeft: 8, padding: '2px 8px', fontSize: 11 }}
            onClick={onAddSource}
          >
            {t('source.add_short')}
          </button>
        )}
        {canReorder && (
          <button
            className="dashboard-add-source-btn"
            style={{ marginLeft: 6, padding: '2px 8px', fontSize: 11 }}
            onClick={() => setEditMode((v) => !v)}
            aria-pressed={editMode}
            title={t('source.edit_mode_help')}
          >
            {editMode ? t('source.edit_mode_done') : t('source.edit_mode')}
          </button>
        )}
        {/* #5124: the badge's off switch lives next to the badges rather than
            in Settings, because Settings persists global server settings and
            this is a per-user preference on a different save path. A reporter
            with 5+ overlapping sources expects it lit constantly; one click
            here stops both the badge and its polling. */}
        {isAuthenticated && onToggleUnreadIndicator && (
          <button
            className="dashboard-add-source-btn"
            style={{ marginLeft: 6, padding: '2px 8px', fontSize: 11 }}
            onClick={() => onToggleUnreadIndicator(!unreadIndicatorEnabled)}
            aria-pressed={unreadIndicatorEnabled}
            title={t('settings.unread_indicator_help')}
          >
            {t('settings.unread_indicator')}
          </button>
        )}
        {/* #5254: only meaningful while the badge is on, so hidden otherwise. */}
        {isAuthenticated && unreadIndicatorEnabled && onToggleUnreadIncludeReplies && (
          <button
            className="dashboard-add-source-btn"
            style={{ marginLeft: 6, padding: '2px 8px', fontSize: 11 }}
            onClick={() => onToggleUnreadIncludeReplies(!unreadIncludeReplies)}
            aria-pressed={unreadIncludeReplies}
            title={t('settings.unread_include_replies_help')}
          >
            {t('settings.unread_include_replies')}
          </button>
        )}
        {/* #5197: sits BESIDE the toggle above, not in place of it. The
            original request was to replace that toggle on the grounds that it
            is duplicated in Settings — it is not; the sidebar chip is its only
            control, and it gates the 15s poll as well as the badge, so
            dropping it would leave no way to stop either. This is the action
            the request was really after: a user with 5+ sources otherwise has
            to open each one to dismiss its badge.

            Shown only when something is unread, so it costs no header space in
            the common case — which is also what keeps both controls fitting on
            a narrow screen. */}
        {isAuthenticated && onMarkAllDmsRead && totalUnreadDms > 0 && (
          <MarkAllReadButton
            className="dashboard-add-source-btn"
            style={{ marginLeft: 6, padding: '2px 8px', fontSize: 11 }}
            onMarkAll={() => onMarkAllDmsRead()}
            disabled={markAllDmsReadPending}
            title={t('source.mark_all_dms_read_help')}
            label={t('source.mark_all_dms_read')}
            unreadCount={totalUnreadDms}
            confirmMessage={t('source.mark_all_dms_read_confirm', { count: totalUnreadDms })}
          />
        )}
      </div>

      {(() => {
        const cards = sources.map((source) => {
        const isUnified = source.id === UNIFIED_SOURCE_ID;
        const status = statusMap.get(source.id);
        const isConnecting = !isUnified && connectingIds?.has(source.id) === true;
        // Unified is a virtual aggregate — show "connected" dot whenever any
        // backing source is connected. Prefer the server-computed
        // `unifiedStatus.connected` and fall back to scanning the per-source
        // statusMap when the poll hasn't landed yet.
        const unifiedConnected = isUnified
          ? unifiedStatus?.connected ??
            Array.from(statusMap.values()).some((s) => s?.connected === true)
          : false;
        const { dotClass, label } = isUnified
          ? unifiedConnected
            ? { dotClass: 'connected', label: t('source.status_connected') }
            : { dotClass: 'disconnected', label: t('source.status_disconnected') }
          : isConnecting
            ? { dotClass: 'connecting', label: t('source.status_connecting') }
            : getStatusInfo(source, status, t);
        const nodeCount = nodeCounts.get(source.id) ?? 0;
        const isSelected = selectedSourceId === source.id;
        // Mesh-activity badge — shown only for enabled sources with a known
        // active count. Unified pulls from the aggregate endpoint so anonymous
        // viewers also see it; per-source uses the gated /status response.
        const activityBadge = source.enabled
          ? isUnified
            ? getActivityBadge(unifiedStatus?.nodeCount ?? nodeCount, unifiedStatus?.activeNodeCount, t)
            : status
              ? getActivityBadge(nodeCount, status.activeNodeCount as number | undefined, t)
              : null
          : null;

        // Show a faint logo watermark behind cards for source types we have
        // brand assets for. Meshtastic sources get the green Meshtastic logo;
        // MeshCore sources get the MeshCore wordmark. Other types render
        // without a watermark.
        const isMeshtastic =
          source.type === 'meshtastic_tcp' || source.type === 'meshtastic_mqtt';
        const isMeshCore = isAnyMeshCoreSourceType(source.type);
        const isMqttBroker = source.type === 'mqtt_broker';
        const isMqttBridge = source.type === 'mqtt_bridge';
        // Reticulum (#3960 Phase 1b): no brand-asset watermark ships yet
        // (that's a later phase), so this class is a no-op until one lands —
        // added now so the branching stays consistent with the other types.
        const isReticulum = source.type === 'reticulum';
        const cardClassName =
          'dashboard-source-card' +
          (isSelected ? ' selected' : '') +
          (isMeshtastic ? ' has-meshtastic-watermark' : '') +
          (isMeshCore ? ' has-meshcore-watermark' : '') +
          (isMqttBroker ? ' has-mqtt-broker-watermark' : '') +
          (isMqttBridge ? ' has-mqtt-bridge-watermark' : '') +
          (isReticulum ? ' has-reticulum-watermark' : '');

        const card = (
          <div
            key={source.id}
            className={cardClassName}
            onClick={() => handleSelectSource(source.id)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => {
              if (e.key === 'Enter' || e.key === ' ') handleSelectSource(source.id);
            }}
          >
            <div className="dashboard-source-card-header">
              <span className="dashboard-source-card-name" title={source.name}>
                {source.name}
              </span>
              {!isUnified &&
                source.type !== 'meshtastic_tcp' &&
                source.type !== 'meshtastic_mqtt' &&
                source.type !== 'meshcore' &&
                source.type !== 'reticulum' && (
                  <span className="dashboard-source-card-badge">{source.type}</span>
                )}
              {!isUnified && (() => {
                const vn = (source.config as any)?.virtualNode;
                return vn?.enabled ? (
                  <span className="dashboard-source-card-badge" title={t('source.virtual_node_badge_title')}>
                    {/* The port is withheld from viewers without `sources:read`. */}
                    {vn.port ? `VN:${vn.port}` : 'VN'}
                  </span>
                ) : null;
              })()}
              {!isUnified && source.type === 'meshcore_mqtt_broker' && typeof status?.clientCount === 'number' && (
                // Embedded MeshCore broker (#6197): observers connected now.
                // Per-connection diagnostics live on the source's Overview tab.
                <span
                  className="dashboard-source-card-badge"
                  title={t('meshcore.broker.card_badge_title', 'Observers connected to this broker')}
                >
                  {t('meshcore.broker.card_badge', '{{count}} obs', { count: status.clientCount })}
                </span>
              )}
              {!isUnified && source.type === 'meshcore' && (() => {
                // Compact Analyzer Observer indicator (#5014 Phase 2 WP3 §4.9).
                // Zero new requests: `status.observer` rides the already-polled
                // useSourceStatuses map — see the MeshCoreManager.getStatus()
                // note in the reuse inventory (spec §1.3).
                const obs = (source.config as ObserverCardConfig | undefined)?.observer;
                if (obs?.enabled !== true) return null;
                const configuredCount =
                  typeof obs.brokerCount === 'number'
                    ? obs.brokerCount
                    : Array.isArray(obs.brokers) && obs.brokers.length > 0
                    ? obs.brokers.length
                    : typeof obs.brokerUrl === 'string' && obs.brokerUrl.trim()
                      ? 1
                      : 0;
                const live = (status as ObserverCardStatus | null | undefined)?.observer;
                const connectedCount = live
                  ? (live.brokers?.filter((b) => b.connected).length ?? (live.connected ? 1 : 0))
                  : null;
                const on = (connectedCount ?? 0) > 0;
                return (
                  <span
                    className="dashboard-source-card-badge"
                    title={
                      connectedCount === null
                        ? t(
                            'source.observer_badge_unknown',
                            'Analyzer Observer configured; status unavailable',
                          )
                        : t(
                            'source.observer_badge_title',
                            'Analyzer Observer: {{connected}} of {{total}} brokers connected',
                            { connected: connectedCount, total: configuredCount },
                          )
                    }
                  >
                    <UiIcon name={on ? 'statusOn' : 'statusOff'} size={12} />{' '}
                    {connectedCount === null ? `OBS ${configuredCount}` : `OBS ${connectedCount}/${configuredCount}`}
                  </span>
                );
              })()}
              {!isUnified && status?.forwarding && (
                <ForwardingPill
                  sourceId={source.id}
                  forwarding={status.forwarding}
                  onToggle={onToggleForwarding}
                />
              )}
              {!isUnified && hasPermission('sources', 'write', { sourceId: source.id }) && (() => {
                // Only show Prune Outside ROI for mqtt_bridge sources that
                // actually have at least one geo bound configured — otherwise
                // the action would no-op server-side.
                const geo = (source.config as any)?.downlinkFilters?.geo;
                const hasGeoBounds =
                  source.type === 'mqtt_bridge' &&
                  geo &&
                  [geo.minLat, geo.maxLat, geo.minLng, geo.maxLng].some((v) => typeof v === 'number');
                return (
                  <KebabMenu
                    sourceId={source.id}
                    sourceEnabled={source.enabled}
                    canDisconnect={
                      (source.config as any)?.autoConnect === false &&
                      status?.connected === true
                    }
                    canPruneOutsideRoi={hasGeoBounds}
                    canResync={
                      source.type === 'meshtastic_tcp' &&
                      status?.connected === true
                    }
                    onEdit={onEditSource}
                    onToggle={onToggleSource}
                    onDelete={onDeleteSource}
                    onDisconnect={onDisconnectSource}
                    onPruneOutsideRoi={onPruneOutsideRoi}
                    onResync={onResyncSource}
                  />
                );
              })()}
            </div>

            <div
              className={`dashboard-source-card-status ${styles.statusRow}`}
              title={status && !status.connected ? (status as { lastError?: string }).lastError ?? undefined : undefined}
            >
              <span className={`dashboard-status-dot ${dotClass}`} />
              <span>{label}</span>
              {activityBadge && (
                <span
                  className={`dashboard-activity-badge dashboard-activity-${activityBadge.tone} ${styles.activityBadge}`}
                  title={activityBadge.title}
                >
                  <span className={styles.activityCount}>{activityBadge.count}</span>
                  <span className={styles.activityWindow}>{activityBadge.window}</span>
                </span>
              )}
              {!isUnified && source.enabled && (() => {
                // Which way MQTT traffic moves through this source (#5794).
                // Reads only the sources this viewer can see. Lives in the
                // wrapping status row: the header has no room for it.
                const direction = getMqttDirection(source, sources, (b) =>
                  resolveBridgeMode(b, statusMap.get(b.id)?.mode, isAdmin),
                );
                if (!direction) return null;
                const text = MQTT_DIRECTION_TEXT[direction];
                let title = t(`source.mqtt_direction.${direction}_title`, text.title);
                // A non-admin may not see every source, so a claim that
                // nothing is linked rests only on the ones they can see.
                if (!isAdmin && (direction === 'monitor' || direction === 'local')) {
                  title += ` ${t('source.mqtt_direction.visible_only', 'Based on the sources you can see.')}`;
                }
                return (
                  <span
                    className={`dashboard-source-card-badge ${styles.mqttDir}${direction === 'downlink' || direction === 'both' ? ` ${styles.mqttDirToMesh}` : ''}`}
                    role="img"
                    title={title}
                    aria-label={title}
                    data-direction={direction}
                    data-testid={`mqtt-direction-${source.id}`}
                  >
                    <UiIcon name={text.icon} size={12} />
                  </span>
                );
              })()}
              {!isUnified && source.enabled && mqttOverlapWarnings && (() => {
                // Overlap / loop warnings that name this source (#5794
                // Phase 3). Advisory: the tooltip lists each one.
                const mine = warningsForSource(mqttOverlapWarnings, source.id);
                if (mine.length === 0) return null;
                const onlyInfo = mine.every((w) => w.severity === 'info');
                const title = mine.map((w) => describeOverlapWarning(t, w)).join('\n');
                return (
                  <span
                    className={`dashboard-source-card-badge ${styles.mqttDir} ${onlyInfo ? styles.mqttOverlapInfo : styles.mqttOverlap}`}
                    role="img"
                    title={title}
                    aria-label={title}
                    data-testid={`mqtt-overlap-${source.id}`}
                  >
                    <UiIcon name={onlyInfo ? 'info' : 'alert'} size={12} />
                  </span>
                );
              })()}
              {!isUnified && source.type === 'meshtastic_tcp' && status?.mqttProxyUnlinked === true && (
                // Proxy to Client is on and nothing carries MQTT (#5013). The
                // server sends the flag only to viewers who may read this
                // source's device configuration.
                <MqttProxyWarning
                  sourceId={source.id}
                  onOpenDeviceMqtt={(id) => void navigate(`/source/${id}/configuration`)}
                />
              )}
              {(() => {
                // MQTT bridges surface `permissionMessage` on their status
                // when the upstream broker denied subscribe or rejected auth.
                // Shown even when the link is connected — the bridge is up
                // but some capabilities are disabled.
                const permMsg = (status as { permissionMessage?: string | null } | null | undefined)
                  ?.permissionMessage;
                return permMsg ? (
                  <span
                    className="dashboard-permission-badge"
                    title={permMsg}
                    aria-label={permMsg}
                  >
                    <UiIcon name="alert" size={14} />
                    {t('source.permission_restricted', 'restricted')}
                  </span>
                ) : null;
              })()}
              {(() => {
                // Per-gateway publisher pool status — visible only on
                // mqtt_bridge sources running in per_gateway mode that
                // have actually opened at least one publisher connection.
                // Tooltip lists each publisher's clientId + connected
                // state + publish count so the operator can see at a
                // glance which gateways are reaching the broker.
                if (!isMqttBridge) return null;
                const publishers = (status as {
                  publishers?: Record<string, {
                    connected: boolean;
                    publishes: number;
                    lastError: string | null;
                  }>;
                } | null | undefined)?.publishers;
                if (!publishers) return null;
                const entries = Object.entries(publishers);
                if (entries.length === 0) return null;
                const total = entries.length;
                const connected = entries.filter(([, e]) => e.connected).length;
                const allConnected = connected === total;
                const lines = entries.map(([clientId, e]) => {
                  const state = e.connected ? 'connected' : 'disconnected';
                  const errSuffix = e.lastError ? ` — ${e.lastError}` : '';
                  return `${state} ${clientId}  (${e.publishes} pub${e.publishes === 1 ? '' : 's'})${errSuffix}`;
                });
                const title = lines.join('\n');
                return (
                  <span
                    className={
                      'dashboard-publisher-badge' +
                      (allConnected ? '' : ' dashboard-publisher-partial')
                    }
                    title={title}
                    aria-label={title}
                  >
                    {allConnected
                      ? t('source.publishers_all_connected', {
                          defaultValue: '{{count}} gateways',
                          count: total,
                        })
                      : t('source.publishers_partial', {
                          defaultValue: '{{connected}}/{{total}} gateways',
                          connected,
                          total,
                        })}
                  </span>
                );
              })()}
              {(() => {
                // Gateway publishers that stopped after repeated rejected
                // logins. The bridge itself may be connected, so this is a
                // badge of its own rather than the "Login rejected" state.
                if (!isMqttBridge) return null;
                const stoppedCount = status?.authStoppedGatewayCount ?? 0;
                if (stoppedCount <= 0) return null;
                const label = t('source.gateways_rejected', {
                  defaultValue: '{{count}} gateways rejected',
                  count: stoppedCount,
                });
                // Ids only reach viewers who may read the source's nodes.
                const ids = status?.authStoppedGateways ?? [];
                const title = [t('source.gateways_rejected_help'), ...ids].join('\n');
                return (
                  <span
                    className={styles.gatewayStoppedBadge}
                    data-testid="gateway-stopped-badge"
                    title={title}
                    aria-label={`${label}. ${title}`}
                  >
                    <UiIcon name="alert" size={12} />
                    {label}
                  </span>
                );
              })()}
            </div>

            <div className="dashboard-source-card-actions">
              {/* Unread DM badge (#5124). The server omits sources the viewer
                  may not read, so a missing entry is "no badge", not "zero". */}
              {(() => {
                const dms = unreadBySource?.[source.id]?.directMessages ?? 0;
                const replies = unreadBySource?.[source.id]?.channelReplies ?? 0;
                const unread = dms + replies;
                if (!isAuthenticated || unread <= 0) return null;
                const dmLabel = t('source.unread_dms', {
                  defaultValue: '{{count}} unread DM',
                  defaultValue_plural: '{{count}} unread DMs',
                  count: dms,
                });
                // #5254: name both parts when replies are counted.
                const replyLabel = t('source.unread_replies', {
                  defaultValue: '{{count}} unread reply',
                  defaultValue_plural: '{{count}} unread replies',
                  count: replies,
                });
                const label = replies === 0 ? dmLabel : dms === 0 ? replyLabel : `${dmLabel}, ${replyLabel}`;
                return (
                  <span className="dashboard-unread-badge" title={label} aria-label={label}>
                    {unread > 99 ? '99+' : unread}
                  </span>
                );
              })()}
              {isAuthenticated ? (
                <span className="dashboard-node-count">{t('source.node_count', { count: nodeCount })}</span>
              ) : (
                <span className="dashboard-lock-icon"><UiIcon name="encrypted" size={16} /></span>
              )}
              {!isUnified && isAdmin && source.enabled &&
                // autoConnect off, or a source that stopped itself after
                // repeated rejected logins (#5596) — both wait for a click.
                // A bridge whose gateway publishers stopped gets the button
                // even while its subscriber is connected: the click restarts
                // only the stopped gateways.
                ((((source.config as any)?.autoConnect === false ||
                  status?.authStopped === true ||
                  status?.evictionStopped === true) &&
                  !status?.connected) ||
                  (status?.authStoppedGatewayCount ?? 0) > 0 ||
                  (status?.evictionStoppedGatewayCount ?? 0) > 0) &&
                onConnectSource && (() => {
                  const pending = connectingIds?.has(source.id) === true;
                  const gatewaysOnly = status?.connected === true;
                  return (
                    <button
                      className="dashboard-open-btn"
                      disabled={pending}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (!pending) onConnectSource(source.id);
                      }}
                      title={
                        (status?.authStopped || status?.evictionStopped
                          ? (status as { permissionMessage?: string | null }).permissionMessage
                          : null) ??
                        (gatewaysOnly ? t('source.retry_gateways_help') : t('source.connect_help'))
                      }
                    >
                      {pending
                        ? t('source.connecting')
                        : gatewaysOnly
                          ? t('source.retry_gateways')
                          : t('source.connect')}
                    </button>
                  );
                })()}
              {!isUnified && (
                <button
                  className="dashboard-open-btn"
                  disabled={!source.enabled}
                  onClick={(e) => {
                    e.stopPropagation();
                    void navigate(`/source/${source.id}`);
                  }}
                >
                  {t('source.open')}
                </button>
              )}
            </div>
          </div>
        );

        // Only real (non-unified) sources are draggable, and only while edit
        // mode is active for a viewer who can reorder. Unified stays pinned at
        // the top.
        return isReordering && !isUnified ? (
          <SortableSourceCard key={source.id} id={source.id}>
            {card}
          </SortableSourceCard>
        ) : card;
        });

        // Wrap the whole list in a drag context only when reordering is
        // enabled. The Unified card sits inside the context but is absent from
        // `items`, so it never participates in the sort.
        return isReordering ? (
          <DndContext
            sensors={sensors}
            collisionDetection={closestCenter}
            onDragEnd={handleDragEnd}
          >
            <SortableContext items={reorderableIds} strategy={verticalListSortingStrategy}>
              {cards}
            </SortableContext>
          </DndContext>
        ) : (
          cards
        );
      })()}

      <div className="dashboard-sidebar-links">
        <button
          className={SIDEBAR_LINK_CLASS}
          onClick={() => navigate('/unified/messages')}
        >
          <UiIcon name="messages" size={18} />
          {t('source.sidebar.unified_messages')}
        </button>
        <button
          className={SIDEBAR_LINK_CLASS}
          onClick={() => navigate('/unified/telemetry')}
        >
          <UiIcon name="telemetry" size={18} />
          {t('source.sidebar.unified_telemetry')}
        </button>
        <button
          className={SIDEBAR_LINK_CLASS}
          onClick={() => navigate('/unified/packets')}
        >
          <UiIcon name="package" size={18} />
          {t('source.sidebar.unified_packets', 'Unified Packets')}
        </button>
        <button
          className={SIDEBAR_LINK_CLASS}
          onClick={() => navigate('/analysis')}
        >
          <UiIcon name="map" size={18} />
          {t('source.sidebar.map_analysis')}
        </button>
        <button
          className={SIDEBAR_LINK_CLASS}
          onClick={() => navigate('/reports')}
        >
          <UiIcon name="reports" size={18} />
          {t('source.sidebar.reports', 'Analysis & Reports')}
        </button>
        {hasPermission('automations', 'read') && (
          <button
            className={SIDEBAR_LINK_CLASS}
            onClick={() => navigate('/automations')}
          >
            <UiIcon name="bot" size={18} />
            {t('source.sidebar.automations', 'Automation Engine')}
          </button>
        )}
      </div>

      {/* Shared footer (issue #4436) — same link set as the per-source
          sidebar. Settings is gated by settings:read (admin short-circuit
          lives inside hasPermission), no longer by the legacy isAdmin prop.
          'settings' is sourcey (Phase 6 #4416); this is the cross-source
          Dashboard, which has no single source in context, so anySource is
          the mirror of the server's union check for the unscoped routes. */}
      <SidebarFooter
        isAdmin={isAdmin}
        canReadSettings={hasPermission('settings', 'read', { anySource: true })}
        onUsersClick={() => navigate('/users')}
        onSettingsClick={() => navigate('/settings')}
        settingsScope="global"
        onNewsClick={onNewsClick}
      />
    </aside>
    {/* Resize handle — a flex sibling between the sidebar and the map so it's
        unaffected by the sidebar's own vertical scroll. Hidden on mobile (the
        sidebar is a fixed-width overlay drawer there). Issue #3356. */}
    <div
      className="dashboard-sidebar-resize-handle"
      role="separator"
      aria-orientation="vertical"
      aria-label={t('source.resize_sidebar')}
      title={t('source.resize_sidebar')}
      tabIndex={0}
      onPointerDown={handleResizeStart}
      onKeyDown={handleResizeKeyDown}
    />
    </>
  );
};

export default DashboardSidebar;
