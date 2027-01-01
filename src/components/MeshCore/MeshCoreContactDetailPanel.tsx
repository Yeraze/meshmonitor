import React, { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { MeshCoreContact } from '../../utils/meshcoreHelpers';
import {
  parsePathHops,
  joinPathHops,
  pathHashBytesOf,
  repeaterHopOptions,
  resolveHop,
  type PathHop,
} from '../../utils/meshcorePath';
import { formatRelativeTime } from '../../utils/datetime';
import { meshcoreLastHeardMs } from '../../utils/meshcoreAge';
import { useSettings } from '../../contexts/SettingsContext';
import { useSource } from '../../contexts/SourceContext';
import { MeshCoreRemoteConsole } from './MeshCoreRemoteConsole';
import { MeshCoreCompanionRemoteConsole } from './MeshCoreCompanionRemoteConsole';
import companionCliStyles from './MeshCoreCompanionCli.module.css';
import { MeshCoreNotOnDeviceNotice } from './MeshCoreNotOnDeviceNotice';
import type { AddContactToDeviceResponse, DiscoverPathStart, MeshCoreActions, MeshCorePositionOverrideInput, TracePathResult, TracePathTimeout, ZeroHopPingResult } from './hooks/useMeshCore';
import { PositionOverrideModal } from '../PositionOverrideModal';
import styles from './MeshCoreContactDetailPanel.module.css';
import api from '../../services/api';
import '../NodeDetailsBlock.css';
import { BatteryChemistrySelect } from '../nodes/BatteryChemistrySelect';
import { useBatteryEstimate } from '../../hooks/useBatteryChemistry';
import { UiIcon } from '../icons';
import { shouldDiscardPosition } from '../../utils/nullIsland';
import { getDiscardInvalidPositions } from '../../utils/positionDisplayConfig';
import { isHiddenByPositionlessAdvert, readHidePositionlessAdverts } from '../../utils/meshcoreAdvertPosition';
import { ShowCoverageLink } from '../Analysis/ShowCoverageLink';
import { MeshCoreSuggestedPathCard } from './MeshCoreSuggestedPathCard';
import type { PathSuggestion, PathEvaluation } from '../../server/services/meshcorePathSuggester.js';
import { DirectRfSection } from '../DirectRfSection';
import { SignFlipNotice } from '../SignFlipNotice';
import { MeshCoreNeighboursFetchProgress } from './MeshCoreNeighboursFetchProgress';
import { MeshCoreTracePathMap } from './MeshCoreTracePathMap';
import { MeshCoreTraceSnrCard } from './MeshCoreTraceSnrCard';
import { MeshCoreTraceSnrCharts } from './MeshCoreTraceSnrCharts';
import { MeshCoreNeighborSnrCharts } from './MeshCoreNeighborSnrCharts';
import { useMeshCoreNeighboursFetch } from './hooks/useMeshCoreNeighboursFetch';
import type { MeshCoreNeighboursFetchActions } from './hooks/meshcoreNeighboursFetchApi';
import NodeNameHistory from '../NodeNameHistory';
import SignalTrendBadge from '../SignalTrendBadge';
import SmartHopsGraphs from '../SmartHopsGraphs';
import LinkQualityGraph from '../LinkQualityGraph';
import { isClockNotSet, formatCompactSpan } from '../../utils/securityClock';
import { copyTextToClipboard } from '../../utils/clipboard';
import { AuthContext } from '../../contexts/authContextObject';
import { usePublicInstanceView } from '../../hooks/usePublicInstanceView';
import {
  canShowMeshCoreContactQr,
  formatMeshCoreContactUrl,
  isValidMeshCoreContactType,
  isValidMeshCoreExportKey,
  type ExportContactOptions,
} from './meshcoreContactQr';
import { MeshCoreContactQrModal } from './MeshCoreContactQrModal';

/** Stand-in so the fetch hook can run unconditionally when no actions are wired. */
const NO_NEIGHBOURS_FETCH_ACTIONS: MeshCoreNeighboursFetchActions = {
  startNeighboursFetch: async () => ({ ok: false, status: 0, error: 'Neighbours fetch is not available here' }),
  getNeighboursFetchProgress: async () => null,
  cancelNeighboursFetch: async () => false,
};

const DEVICE_TYPE_KEYS: Record<number, string> = {
  0: 'meshcore.device_type.unknown',
  1: 'meshcore.device_type.companion',
  2: 'meshcore.device_type.repeater',
  3: 'meshcore.device_type.room_server',
};

interface MeshCoreContactDetailPanelProps {
  contact: MeshCoreContact | null;
  publicKey: string;
  /** Trigger CMD_RESET_PATH for this contact. Provided by the parent's
   *  MeshCoreActions; unset means the button is hidden (e.g. read-only
   *  embeds that don't have the actions wired up). */
  onResetPath?: (publicKey: string) => Promise<boolean>;
  /** Trigger CMD_SHARE_CONTACT for this contact, broadcasting their saved
   *  advert to nearby nodes. Unset hides the Share button. */
  onShareContact?: (publicKey: string) => Promise<{ ok: boolean; error?: string }>;
  /** Manually push a forwarding route into the device's contact record
   *  via CMD_ADD_UPDATE_CONTACT. `outPath` is a comma-separated hex chain
   *  ("a3,7f,02"). Unset hides the Define Path… button. */
  onSetOutPath?: (publicKey: string, outPath: string, hashBytes?: 1 | 2 | 3) => Promise<boolean>;
  /** Suggest a DM path from stored evidence (#6634). Unset hides Suggest Path. */
  onSuggestPath?: (publicKey: string) => Promise<PathSuggestion | null>;
  /** Known contacts used to build a path by repeater name (the picker maps a
   *  repeater to its first-public-key-byte hop). Typically the full contact
   *  list; the panel filters to repeaters/room servers internally. */
  repeaters?: MeshCoreContact[];
  /** This source's own node key, so trace SNR rows can say "This node" (#5722). */
  selfPublicKey?: string | null;
  /** Send a trace-path diagnostic along the contact's cached path and
   *  return per-hop SNR data. Unset hides the Trace Path button. */
  onTracePath?: (publicKey: string, opts?: { autoReturn?: boolean }) => Promise<TracePathResult | TracePathTimeout | null>;
  /** Zero-hop ping (#4393) — trace along a synthetic one-hop path so a reply
   *  proves the node is in direct RF range. Unset hides the Ping button. */
  onPingZeroHop?: (publicKey: string) => Promise<ZeroHopPingResult>;
  /** Flood a path-discovery request to learn the forwarding route. The
   *  path update arrives asynchronously; resolves with the wait budget the
   *  button counts down (#5508), or null on failure. Unset hides the button. */
  onDiscoverPath?: (publicKey: string) => Promise<DiscoverPathStart | null>;
  /** Current favorite state for this contact (issue #5507). Favorites live
   *  server-side on the node list, not on the contact record (#3588), so the
   *  caller looks this up from the node rows by `publicKey` the same way the
   *  DM list's pinned-star badge does. Defaults to `false`. */
  isFavorite?: boolean;
  /** Toggle the server-side favorite flag for this contact (issue #5507).
   *  Reuses the exact `setNodeFavorite` action the Nodes list star uses
   *  (#3588), including its #4840 best-effort device-flag push, so the
   *  list, map, and this panel's star all agree. Unset hides the star. */
  onToggleFavorite?: (publicKey: string, isFavorite: boolean) => Promise<boolean>;
  /** Set or clear this contact's location override (#5842). MeshMonitor-only,
   *  so it works on Companion and Repeater sources and while disconnected.
   *  Unset hides the Override location button. */
  onSetPositionOverride?: (publicKey: string, data: MeshCorePositionOverrideInput) => Promise<void>;
  /** #5964: open the MeshCore Nodes map on this node and open its popup.
   *  The button shows only when the map would draw the node. Unset hides it. */
  onShowOnMap?: (publicKey: string) => void;
  /** `nodes:write` on this source, the permission the Meshtastic override
   *  route takes. Not tied to the connection, unlike `canWriteNodes`. */
  canEditPositionOverride?: boolean;
  /** Whether the current user may invoke write actions on this source's
   *  `nodes` resource. Required to gate the Reset Path / Share / Edit
   *  buttons, and (issue #5507) the favorite star. */
  canWriteNodes?: boolean;
  /** `traceroute:write` on this source (#5898). Gates the Trace Path button,
   *  which sends a trace over the mesh. */
  canTraceroute?: boolean;
  /** Is the source's device a Companion? Reset Path / Share Contact /
   *  manual edit are all companion-only. Defaults to `true` so callers
   *  that don't pass this still see the buttons when handlers are
   *  supplied. */
  isCompanion?: boolean;
  /** Remove a contact from the device. Unset hides the Remove button. */
  onRemoveContact?: (publicKey: string) => Promise<boolean>;
  /** Add a node the radio doesn't hold to its contact list (#5349). Shown
   *  only when `contact.onDevice === false`. Unset hides the button. */
  onAddToDevice?: (publicKey: string, confirmFull?: boolean) => Promise<AddContactToDeviceResponse>;
  /** Export a contact as a signed advert blob. Unset hides the Export button and signed-advert section in the QR modal. */
  onExportContact?: (publicKey: string, opts?: ExportContactOptions) => Promise<number[] | null>;
  /** Whether the viewer holds `nodes:read` on this source (gates the local `contact/add` QR Code button). Defaults to true. */
  canReadNodes?: boolean;
  /** Whether the radio is currently connected for starting a new signed contact export.
   *  Tracked separately from `onExportContact` so a transient disconnect hides
   *  the Export button without unmounting an open QR modal. Defaults to true. */
  exportConnected?: boolean;
  /** Query the neighbour list from a remote repeater. Unset hides the
   *  Neighbours button. Used only when `neighboursFetchActions` is unset:
   *  it reads one page, so at most 10 neighbours (#5413). */
  onGetNeighbours?: (publicKey: string, opts?: { count?: number }) => Promise<{
    total: number;
    neighbours: { publicKeyPrefix: string; heardSecondsAgo: number; snr: number }[];
  } | null>;
  /** Paged neighbour fetch (#5413): the Neighbours button reads the whole
   *  table (up to five pages, one a minute) with live progress and Cancel.
   *  Takes precedence over `onGetNeighbours` for the fetch itself. */
  neighboursFetchActions?: MeshCoreNeighboursFetchActions;
  /** When provided AND the contact is a Repeater (advType=2) or Room
   *  Server (advType=3), the remote-administration console is mounted
   *  below the details block. Pass the four hook actions it needs; leave
   *  unset to hide the console (e.g. on read-only sources). */
  remoteAdminActions?: Pick<
    MeshCoreActions,
    | 'loginRemote'
    | 'loginRemoteWithSaved'
    | 'getLoginProgress'
    | 'cancelLogin'
    | 'sendCliCommand'
    | 'getRemoteAdminCapability'
    | 'forgetRemoteCredential'
    | 'getRemoteStatus'
    | 'getRemoteAdminSession'
    | 'logoutRemote'
  > & Partial<Pick<MeshCoreActions, 'readRemoteSettings' | 'saveRemoteSettings'>>;
  /** This source's radio, for the remote settings airtime estimate (#6256). */
  localRadio?: { sf?: number; bw?: number; cr?: number } | null;
  /** Whether the current user may invoke write actions on this source's
   *  `remote_admin` resource. When false the console is hidden even if
   *  `remoteAdminActions` is supplied. */
  canRemoteAdmin?: boolean;
  /** True when this MeshCore source is in strict receive-only mode (#4547
   *  Phase 2). Threaded to MeshCoreRemoteConsole; WP3 wires the actual
   *  gating of the six RF buttons on this panel (Reset/Share/Trace/Ping/
   *  Discover path/Neighbours). */
  receiveOnly?: boolean;
  /** #5390: when this source first heard the node, epoch MILLISECONDS (the
   *  durable `meshcore_nodes.firstHeard`). Unset hides the row. */
  firstHeard?: number;
  /** The connected radio runs fw 1.18.0+ (companion protocol 14), so it can
   *  grant and send remote CLI to other companions (#5867). */
  localNativeCli?: boolean;
  /** Allow or stop this contact running CLI commands on the radio (#5867).
   *  Resolves an error message, or null. Unset hides the toggle. */
  onSetRemoteCli?: (publicKey: string, allowed: boolean) => Promise<string | null>;
  /** `configuration:write` on this source; the toggle needs it. */
  canWriteConfig?: boolean;
  /** `traceroute:write` on this source: may clear trace SNR history (#5970).
   *  Unlike `canTraceroute` it does not need a connected radio. */
  canClearTraceSnr?: boolean;
  /** Global `settings:write`: may change the node's battery chemistry (#6600). */
  canEditBatteryChemistry?: boolean;
}

/** ContactInfo.flags bit: this contact may run CLI commands on us (#5867). */
const CONTACT_FLAG_REMOTE_CLI = 0x10;

const COLLAPSED_KEY = 'meshcoreContactDetailsCollapsed';

/**
 * Discover Path progress (#5508). `waiting` counts down the server's budget
 * (MeshCore One's formula, 20–60 s) for the target's reply. The countdown is
 * UI-only: it sends nothing and never retransmits, so it costs no airtime.
 */
type DiscoverPathState =
  | { phase: 'idle' }
  | { phase: 'sending' }
  | { phase: 'waiting'; deadline: number }
  | { phase: 'success'; hops: number }
  | { phase: 'timeout' };

/** The contact's route as it stood when Discover Path was pressed. */
interface DiscoverPathBaseline {
  outPath: string | null;
  pathLen: number | null;
  pathDiscoveredAt: number | null;
}
const TRACE_AUTO_RETURN_KEY = 'meshcoreTraceAutoReturn';

export const MeshCoreContactDetailPanel: React.FC<MeshCoreContactDetailPanelProps> = ({
  contact,
  publicKey,
  isFavorite = false,
  onToggleFavorite,
  onSetPositionOverride,
  onShowOnMap,
  canEditPositionOverride = false,
  onResetPath,
  onShareContact,
  onSetOutPath,
  onSuggestPath,
  repeaters,
  selfPublicKey,
  onTracePath,
  onPingZeroHop,
  onDiscoverPath,
  onRemoveContact,
  onAddToDevice,
  onExportContact,
  canReadNodes = true,
  exportConnected = true,
  onGetNeighbours,
  neighboursFetchActions,
  canWriteNodes = false,
  canTraceroute = false,
  isCompanion = true,
  remoteAdminActions,
  localRadio,
  canRemoteAdmin = false,
  receiveOnly = false,
  firstHeard,
  localNativeCli = false,
  onSetRemoteCli,
  canWriteConfig = false,
  canClearTraceSnr = false,
  canEditBatteryChemistry = false,
}) => {
  const { t } = useTranslation();
  // #6600: MeshCore reports battery as voltage only; estimate a percent.
  const batteryEstimate = useBatteryEstimate();
  const batteryVolts = typeof contact?.batteryMv === 'number' && contact.batteryMv > 0 ? contact.batteryMv / 1000 : null;
  const estimatedBattery = batteryEstimate(publicKey, batteryVolts);
  // Bumped when the trace SNR card clears the history, so the charts reload.
  const [traceSnrReloadKey, setTraceSnrReloadKey] = useState(0);
  const [remoteCliBusy, setRemoteCliBusy] = useState(false);
  const [remoteCliError, setRemoteCliError] = useState<string | null>(null);
  useEffect(() => { setRemoteCliError(null); }, [publicKey]);
  const { timeFormat, dateFormat, telemetryVisualizationHours } = useSettings();
  // Link history (#6262): lazy so the charts and their queries mount only when opened.
  const [linkHistoryOpen, setLinkHistoryOpen] = useState(false);
  const { sourceId } = useSource();
  // Tracks the currently-selected contact synchronously (unlike the
  // `publicKey` prop, which an in-flight async closure captured at call
  // time and won't see update) so a stale reply can detect that the user
  // has since switched contacts.
  const publicKeyRef = useRef(publicKey);
  publicKeyRef.current = publicKey;

  /**
   * Every action on this panel is "for the contact that was selected when the
   * button was pressed". Call this first; the predicate it returns is false
   * once the user has moved on, which is the signal to drop the reply on the
   * floor rather than paint it onto whoever is selected now.
   *
   * The contact-change effect already clears these fields on switch, so the
   * bug this guards is specifically a reply landing *after* that clear
   * (#4514 for ping, #4517 for trace path, and the rest of the handlers here,
   * which all had the identical shape).
   *
   * One guard used by every handler, rather than the same three-line check
   * copy-pasted nine times — a check that exists in nine places is a check
   * that will exist in eight after the next handler is added.
   */
  const beginContactAction = useCallback(() => {
    const startedFor = publicKeyRef.current;
    return () => startedFor === publicKeyRef.current;
  }, []);
  const [isCollapsed, setIsCollapsed] = useState<boolean>(() => {
    return localStorage.getItem(COLLAPSED_KEY) === 'true';
  });
  // Location override modal (#5842).
  const [overrideModalOpen, setOverrideModalOpen] = useState(false);
  // Favorite toggle state (#5507).
  const [favoriteBusy, setFavoriteBusy] = useState(false);
  const [favoriteError, setFavoriteError] = useState<string | null>(null);
  // The server-confirmed value, shown until the `isFavorite` prop catches up:
  // the prop only changes when the node list refetches (a few seconds later),
  // so without this the star looks like the click did nothing.
  const [favoriteOverride, setFavoriteOverride] = useState<boolean | null>(null);
  const shownFavorite = favoriteOverride ?? isFavorite;
  useEffect(() => {
    if (favoriteOverride !== null && favoriteOverride === isFavorite) setFavoriteOverride(null);
  }, [isFavorite, favoriteOverride]);

  const [resetting, setResetting] = useState(false);
  const [resetError, setResetError] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [shareError, setShareError] = useState<string | null>(null);
  const [shareSuccess, setShareSuccess] = useState(false);

  // Trace-path state
  const [tracing, setTracing] = useState(false);
  // Auto return path (#5485): bring the trace back along the same route.
  // On by default, remembered per browser.
  const [traceAutoReturn, setTraceAutoReturn] = useState<boolean>(() => {
    try {
      return localStorage.getItem(TRACE_AUTO_RETURN_KEY) !== 'false';
    } catch {
      return true;
    }
  });
  const toggleTraceAutoReturn = (next: boolean) => {
    setTraceAutoReturn(next);
    try {
      localStorage.setItem(TRACE_AUTO_RETURN_KEY, String(next));
    } catch {
      /* private window / blocked storage: keep the in-memory choice */
    }
  };
  const [traceResult, setTraceResult] = useState<TracePathResult | null>(null);
  const [traceError, setTraceError] = useState<string | null>(null);
  const [discoverState, setDiscoverState] = useState<DiscoverPathState>({ phase: 'idle' });
  const [discoverNow, setDiscoverNow] = useState(() => Date.now());
  const discoverBaselineRef = useRef<DiscoverPathBaseline | null>(null);
  const discovering = discoverState.phase === 'sending' || discoverState.phase === 'waiting';

  // Zero-hop ping state (#4393)
  const [pinging, setPinging] = useState(false);
  const [pingResult, setPingResult] = useState<ZeroHopPingResult | null>(null);

  // Remove contact state
  const [removing, setRemoving] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);

  // Export contact state & QR modal (#6257)
  const [exporting, setExporting] = useState(false);
  const [exportSuccess, setExportSuccess] = useState(false);
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // Neighbours state
  const [neighboursLoading, setNeighboursLoading] = useState(false);
  const [neighboursData, setNeighboursData] = useState<{
    total: number;
    neighbours: { publicKeyPrefix: string; name?: string | null; heardSecondsAgo: number; snr: number }[];
    fetchedAt?: number;
  } | null>(null);

  // Paged neighbour fetch (#5413). Runs for minutes; the hook polls progress.
  const neighboursFetch = useMeshCoreNeighboursFetch(neighboursFetchActions ?? NO_NEIGHBOURS_FETCH_ACTIONS);
  const resetNeighboursFetch = neighboursFetch.reset;
  // Stop watching when the selected node changes. The server fetch keeps
  // going; pressing Neighbours on that node again re-attaches to it.
  useEffect(() => {
    resetNeighboursFetch();
  }, [publicKey, resetNeighboursFetch]);

  // Path-editor modal state. The hop chain is built by repeater name; each
  // hop is a 1-byte hex routing hash.
  const [editorOpen, setEditorOpen] = useState(false);
  const [editorHops, setEditorHops] = useState<PathHop[]>([]);
  const [editorHashBytes, setEditorHashBytes] = useState<1 | 2 | 3>(1);
  const [customByte, setCustomByte] = useState('');
  const [editorSaving, setEditorSaving] = useState(false);
  const [editorError, setEditorError] = useState<string | null>(null);
  // Suggested path (#6634): null = card closed.
  const [suggest, setSuggest] = useState<{ loading: boolean; data: PathSuggestion | null; error: string | null } | null>(null);
  const [suggestApplying, setSuggestApplying] = useState(false);

  useEffect(() => {
    localStorage.setItem(COLLAPSED_KEY, isCollapsed.toString());
  }, [isCollapsed]);

  // Clear transient action state when the selected contact changes so a
  // previous failure / success doesn't bleed into a new node.
  useEffect(() => {
    setFavoriteBusy(false);
    setFavoriteError(null);
    setFavoriteOverride(null);
    setResetError(null);
    setResetting(false);
    setShareError(null);
    setSharing(false);
    setShareSuccess(false);
    setEditorOpen(false);
    setEditorError(null);
    setEditorSaving(false);
    setSuggest(null);
    setSuggestApplying(false);
    setTracing(false);
    setTraceResult(null);
    setTraceError(null);
    setDiscoverState({ phase: 'idle' });
    discoverBaselineRef.current = null;
    setRemoving(false);
    setRemoveError(null);
    setExporting(false);
    setExportSuccess(false);
    setQrModalOpen(false);
    setNeighboursLoading(false);
    setNeighboursData(null);
    setPinging(false);
    setPingResult(null);
  }, [sourceId, publicKey]);

  // Auto-load stored neighbor data from the database for repeaters.
  const loadStoredNeighbors = useCallback(async () => {
    if (!sourceId || contact?.advType !== 2) return;
    try {
      const resp = await api.get<{
        success: boolean;
        data: { items: Array<{ neighborPublicKey: string; neighborName: string | null; snr: number | null; lastHeardSecs: number | null; timestamp: number }> };
      }>(`/api/sources/${sourceId}/meshcore/neighbors?since=0&node=${encodeURIComponent(publicKey)}`);
      if (resp.success && resp.data.items.length > 0) {
        const ts = resp.data.items[0].timestamp;
        const nowMs = Date.now();
        setNeighboursData({
          total: resp.data.items.length,
          neighbours: resp.data.items.map((n) => ({
            publicKeyPrefix: n.neighborPublicKey.substring(0, 8),
            name: n.neighborName,
            // lastHeardSecs is the repeater-reported age as of `timestamp`
            // (when we polled it); add elapsed time since then so the value
            // keeps counting up rather than freezing at the poll-time age.
            heardSecondsAgo: (n.lastHeardSecs ?? 0) + Math.max(0, Math.floor((nowMs - n.timestamp) / 1000)),
            snr: n.snr ?? 0,
          })),
          fetchedAt: ts,
        });
      }
    } catch {
      // Stored data is a nicety — if the fetch fails, the user can
      // still click Neighbours to fetch live data.
    }
  }, [sourceId, publicKey, contact?.advType]);

  useEffect(() => {
    void loadStoredNeighbors();
  }, [loadStoredNeighbors]);

  const name = contact?.advName || contact?.name || `${publicKey.substring(0, 8)}…`;
  const advType = contact?.advType;
  const rssi = contact?.rssi;
  const snr = contact?.snr;
  const lastSeen = contact?.lastSeen;
  const lastAdvert = contact?.lastAdvert;
  const pathLen = contact?.pathLen;
  const outPath = contact?.outPath;
  const latitude = contact?.latitude;
  const longitude = contact?.longitude;
  const hasPosition = typeof latitude === 'number' && typeof longitude === 'number';
  // #5964: Show on Map only for a node the MeshCore map draws. It drops
  // invalid fixes (null island etc.) and, with the #5578 toggle on, a node
  // whose latest advert had no position (an override or the local node stays).
  const canShowOnMap = !!onShowOnMap
    && hasPosition
    && !shouldDiscardPosition(latitude!, longitude!, undefined, getDiscardInvalidPositions())
    && (contact?.isLocal === true || !isHiddenByPositionlessAdvert(contact, readHidePositionlessAdverts()));
  const pathKnown = typeof pathLen === 'number' && pathLen !== null && pathLen >= 0;
  // Favorite is not companion-only (#3588 covers every role), so unlike the
  // other action buttons below this doesn't gate on `isCompanion` — the
  // device-flag push it triggers server-side is already best-effort and
  // companion-only on its own (meshcoreManager.pushFavoriteToDevice).
  const canShowFavoriteButton = !!onToggleFavorite && canWriteNodes;
  // #5842: MeshMonitor-only, so not companion-only and not tied to the link.
  const canShowOverrideButton = !!onSetPositionOverride && canEditPositionOverride;
  const canShowResetButton =
    !!onResetPath && canWriteNodes && isCompanion;
  const canShowShareButton =
    !!onShareContact && canWriteNodes && isCompanion;
  const canShowEditButton =
    !!onSetOutPath && canWriteNodes && isCompanion;

  // Repeater/room options for the path picker, derived from the contact list.
  const hopOptions = React.useMemo(
    () => repeaterHopOptions(repeaters ?? [], editorHashBytes),
    [repeaters, editorHashBytes],
  );
  // A direct neighbour (pathLen 0) is traced through its own hash (#5914),
  // which only works when it forwards traces: a repeater or room server.
  const targetForwardsTraces = advType === 2 || advType === 3;
  const canShowTraceButton =
    !!onTracePath && canTraceroute && isCompanion && pathKnown &&
    (pathLen! > 0 || targetForwardsTraces);
  // Ping needs no cached path (that is the point — it builds a synthetic
  // one-hop path from the contact's own key hash), so unlike Trace Path it is
  // offered whether or not an out_path is known.
  const canShowPingButton =
    !!onPingZeroHop && canWriteNodes && isCompanion;
  const canShowDiscoverButton =
    !!onDiscoverPath && canWriteNodes && isCompanion;
  const canShowRemoveButton =
    !!onRemoveContact && canWriteNodes && isCompanion;
  const auth = useContext(AuthContext);
  const publicView = usePublicInstanceView();
  const isSelfContact =
    contact?.isLocal === true
    || (!!selfPublicKey && publicKey.toLowerCase() === selfPublicKey.toLowerCase());
  // Companion firmware only exports the local node when the pubkey is omitted (`'self'`).
  const effectiveExportKey = isSelfContact ? 'self' : publicKey;
  const qrName = contact?.isLocal === true ? name.replace(/\s+\(local\)$/, '') : name;
  const qrAdvType = isValidMeshCoreContactType(advType)
    ? advType
    : isSelfContact && isCompanion
      ? 1
      : undefined;
  const canShowQrButton = canShowMeshCoreContactQr({
    publicKey,
    advType: qrAdvType,
    canReadNodes,
    hidePublicKeys: publicView.hidePublicKeys,
    hideLongNames: publicView.hideLongNames,
  });
  const exportAuthBlocked =
    publicView.active || (auth !== undefined && auth.authStatus?.authenticated !== true);
  const canMountExport =
    !!onExportContact && canReadNodes && isCompanion && isValidMeshCoreExportKey(effectiveExportKey) && !exportAuthBlocked;
  const canShowExportButton = canMountExport && exportConnected;
  const exportNotOnDevice = !isSelfContact && contact?.onDevice === false;
  const exportNotOnDeviceTitle = exportNotOnDevice
    ? t('meshcore.not_on_device.control_tooltip', "This node is not in the radio's contact list. Add it to the radio first.")
    : undefined;
  useEffect(() => {
    if (!canShowQrButton) setQrModalOpen(false);
  }, [canShowQrButton]);
  const canShowNeighboursButton =
    !!onGetNeighbours && isCompanion && advType === 2;

  const handleToggleFavorite = async () => {
    if (!onToggleFavorite || favoriteBusy) return;
    const isCurrent = beginContactAction();
    setFavoriteBusy(true);
    setFavoriteError(null);
    try {
      const next = !shownFavorite;
      const ok = await onToggleFavorite(publicKey, next);
      if (!isCurrent()) return;
      if (ok) {
        setFavoriteOverride(next);
      } else {
        setFavoriteError(t('meshcore.favorite.failed', 'Failed to update favorite'));
      }
    } finally {
      if (isCurrent()) setFavoriteBusy(false);
    }
  };

  const handleTracePath = async () => {
    if (!onTracePath || tracing) return;
    const isCurrent = beginContactAction();
    setTracing(true);
    setTraceError(null);
    setTraceResult(null);
    try {
      const result = await onTracePath(publicKey, { autoReturn: traceAutoReturn });
      if (!isCurrent()) return;
      if (result && 'timedOut' in result) {
        // #5588: the server waited as long as the radio said the trace could
        // take. Say how long; do not send another one.
        setTraceError(
          result.waitMs !== null
            ? t('meshcore.contact_details.trace_path_timeout', 'No reply within {{seconds}} s.', {
                seconds: Math.round(result.waitMs / 1000),
              })
            : t('meshcore.contact_details.trace_path_timeout_no_time', 'No reply. The trace timed out.'),
        );
      } else if (result) {
        setTraceResult(result);
      } else {
        setTraceError(
          t('meshcore.contact_details.trace_path_error', 'Trace path failed or timed out.'),
        );
      }
    } finally {
      if (isCurrent()) setTracing(false);
    }
  };

  const handlePingZeroHop = async () => {
    if (!onPingZeroHop || pinging) return;
    const isCurrent = beginContactAction();
    setPinging(true);
    setPingResult(null);
    try {
      const result = await onPingZeroHop(publicKey);
      if (!isCurrent()) return;
      setPingResult(result);
    } finally {
      if (isCurrent()) setPinging(false);
    }
  };

  const handleResetPath = async () => {
    if (!onResetPath || resetting) return;
    const confirmMessage = t(
      'meshcore.contact_details.reset_path_confirm',
      `Clear the cached route to ${name}? The next send to this contact will rediscover the path via flooding.`,
    );
    if (typeof window !== 'undefined' && !window.confirm(confirmMessage)) {
      return;
    }
    const isCurrent = beginContactAction();
    setResetting(true);
    setResetError(null);
    try {
      const ok = await onResetPath(publicKey);
      if (!isCurrent()) return;
      if (!ok) {
        setResetError(
          t('meshcore.contact_details.reset_path_error', 'Reset path failed.'),
        );
      }
    } finally {
      if (isCurrent()) setResetting(false);
    }
  };

  const handleDiscoverPath = async () => {
    if (!onDiscoverPath || discovering) return;
    const isCurrent = beginContactAction();
    discoverBaselineRef.current = {
      outPath: contact?.outPath ?? null,
      pathLen: contact?.pathLen ?? null,
      pathDiscoveredAt: contact?.pathDiscoveredAt ?? null,
    };
    setDiscoverState({ phase: 'sending' });
    let started: DiscoverPathStart | null;
    try {
      started = await onDiscoverPath(publicKey);
    } catch {
      started = null;
    }
    if (!isCurrent()) return;
    if (!started) {
      // The hook already reported the send error; go back to the plain button.
      setDiscoverState({ phase: 'idle' });
      return;
    }
    const now = Date.now();
    setDiscoverNow(now);
    setDiscoverState({ phase: 'waiting', deadline: now + started.discoveryTimeoutMs });
  };

  // Countdown + expiry for a Discover Path in flight (#5508). UI-only: no
  // packet is sent from here. Cleanup runs on success, on contact switch
  // (the reset effect drops the phase to idle) and on unmount.
  const discoverDeadline = discoverState.phase === 'waiting' ? discoverState.deadline : null;
  useEffect(() => {
    if (discoverDeadline === null) return;
    const tick = setInterval(() => setDiscoverNow(Date.now()), 1000);
    const expire = setTimeout(
      () => setDiscoverState((prev) => (prev.phase === 'waiting' ? { phase: 'timeout' } : prev)),
      Math.max(0, discoverDeadline - Date.now()),
    );
    return () => {
      clearInterval(tick);
      clearTimeout(expire);
    };
  }, [discoverDeadline]);

  // Reply detection (#5508). A PATH_DISCOVERY_RESPONSE reaches this panel as
  // a contact update (socket `meshcore:contact:updated` → contacts list →
  // `contact` prop). The server stamps `pathDiscoveredAt` on that update, so
  // a reply counts even when the route it returns matches the cached one.
  // A changed outPath/pathLen also counts, which covers the PathUpdated push
  // (re-read from the device, carries no stamp). Limitation: a device
  // re-read can drop the in-memory stamp, so a reply that both returns the
  // same route AND reaches us only via that re-read reads as "no response".
  useEffect(() => {
    if (discoverState.phase !== 'waiting' || !contact) return;
    const base = discoverBaselineRef.current;
    if (!base) return;
    const stamp = contact.pathDiscoveredAt ?? null;
    const stamped = stamp !== null && stamp !== base.pathDiscoveredAt;
    const pathLenNow = contact.pathLen;
    const known = typeof pathLenNow === 'number' && pathLenNow >= 0;
    const changed = known
      && ((contact.outPath ?? null) !== base.outPath || pathLenNow !== base.pathLen);
    if ((stamped && known) || changed) {
      setDiscoverState({ phase: 'success', hops: pathLenNow as number });
    }
  }, [contact, discoverState.phase]);

  const discoverSecondsLeft = discoverState.phase === 'waiting'
    ? Math.max(0, Math.ceil((discoverState.deadline - discoverNow) / 1000))
    : 0;

  const openEditor = () => {
    const hops = parsePathHops(outPath);
    setEditorHops(hops);
    setEditorHashBytes(pathHashBytesOf(hops));
    setCustomByte('');
    setEditorError(null);
    setEditorOpen(true);
  };

  // Max hops the firmware allows (bottom 6 bits of the packed path_len byte),
  // also bounded by the 64-byte path buffer (hops * hashBytes <= 64).
  const maxHops = Math.min(63, Math.floor(64 / editorHashBytes));

  const addHop = (byte: PathHop) => {
    if (editorHops.length >= maxHops) return;
    setEditorHops((prev) => [...prev, byte]);
  };

  // Changing the hash width invalidates existing hex hops (a 1-byte "a3" can't
  // be widened without the repeater's extra bytes), so clear them.
  const changeHashBytes = (next: 1 | 2 | 3) => {
    if (next === editorHashBytes) return;
    setEditorHashBytes(next);
    setEditorHops([]);
    setCustomByte('');
    setEditorError(null);
  };

  const addCustomHop = () => {
    const tok = customByte.trim().toLowerCase();
    if (!new RegExp(`^[0-9a-f]{${editorHashBytes * 2}}$`).test(tok)) {
      setEditorError(
        t('meshcore.contact_details.edit_path_invalid_byte', `Enter a ${editorHashBytes}-byte hex hash (${editorHashBytes * 2} hex chars).`),
      );
      return;
    }
    setEditorError(null);
    addHop(tok);
    setCustomByte('');
  };

  const removeHop = (index: number) => {
    setEditorHops((prev) => prev.filter((_, i) => i !== index));
  };

  const moveHop = (index: number, delta: number) => {
    setEditorHops((prev) => {
      const next = [...prev];
      const target = index + delta;
      if (target < 0 || target >= next.length) return prev;
      [next[index], next[target]] = [next[target], next[index]];
      return next;
    });
  };

  const handleSaveEditor = async () => {
    if (!onSetOutPath || editorSaving) return;
    if (editorHops.length > maxHops) {
      setEditorError(
        t('meshcore.contact_details.edit_path_too_long', `Path too long: ${editorHops.length} hops (max ${maxHops}).`),
      );
      return;
    }
    const isCurrent = beginContactAction();
    setEditorSaving(true);
    setEditorError(null);
    try {
      const ok = await onSetOutPath(publicKey, joinPathHops(editorHops), editorHashBytes);
      if (!isCurrent()) return;
      if (!ok) {
        setEditorError(
          t('meshcore.contact_details.edit_path_save_failed', 'Save failed.'),
        );
      } else {
        setEditorOpen(false);
      }
    } finally {
      if (isCurrent()) setEditorSaving(false);
    }
  };

  const handleSuggestPath = async () => {
    if (!onSuggestPath) return;
    const isCurrent = beginContactAction();
    setSuggest({ loading: true, data: null, error: null });
    const data = await onSuggestPath(publicKey);
    if (!isCurrent()) return;
    setSuggest(data
      ? { loading: false, data, error: null }
      : { loading: false, data: null, error: t('meshcore.suggested_path.failed', 'Could not load a suggestion.') });
  };

  const applySuggestedPath = async (ev: PathEvaluation) => {
    if (!onSetOutPath || suggestApplying) return;
    const isCurrent = beginContactAction();
    setSuggestApplying(true);
    try {
      const ok = await onSetOutPath(publicKey, ev.outPath, ev.hashBytes as 1 | 2 | 3);
      if (!isCurrent()) return;
      if (ok) setSuggest(null);
      else setSuggest((prev) => prev && { ...prev, error: t('meshcore.contact_details.edit_path_save_failed', 'Save failed.') });
    } finally {
      if (isCurrent()) setSuggestApplying(false);
    }
  };

  const editSuggestedPath = (ev: PathEvaluation) => {
    setEditorHops(ev.hops.map((h) => h.token));
    setEditorHashBytes(ev.hashBytes as 1 | 2 | 3);
    setCustomByte('');
    setEditorError(null);
    setEditorOpen(true);
  };

  const handleShareContact = async () => {
    if (!onShareContact || sharing) return;
    const confirmMessage = t(
      'meshcore.contact_details.share_contact_confirm',
      `Broadcast ${name}'s contact info to nearby nodes? This sends a zero-hop advert with their identity, name and position.`,
    );
    if (typeof window !== 'undefined' && !window.confirm(confirmMessage)) {
      return;
    }
    const isCurrent = beginContactAction();
    setSharing(true);
    setShareError(null);
    setShareSuccess(false);
    try {
      const result = await onShareContact(publicKey);
      if (!isCurrent()) return;
      if (result.ok) {
        setShareSuccess(true);
        window.setTimeout(() => setShareSuccess(false), 2200);
      } else {
        setShareError(
          result.error ||
            t('meshcore.contact_details.share_contact_error', 'Share contact failed.'),
        );
      }
    } finally {
      if (isCurrent()) setSharing(false);
    }
  };

  const handleRemoveContact = async () => {
    if (!onRemoveContact || removing) return;
    const confirmMessage = t(
      'meshcore.contact_details.remove_contact_confirm',
      `Remove ${name} from the device's contact list? This cannot be undone.`,
    );
    if (typeof window !== 'undefined' && !window.confirm(confirmMessage)) return;
    const isCurrent = beginContactAction();
    setRemoving(true);
    setRemoveError(null);
    try {
      const ok = await onRemoveContact(publicKey);
      if (!isCurrent()) return;
      if (!ok) {
        setRemoveError(t('meshcore.contact_details.remove_contact_error', 'Remove contact failed.'));
      }
    } finally {
      if (isCurrent()) setRemoving(false);
    }
  };

  const handleExportContact = async () => {
    if (!onExportContact || exporting) return;
    const isCurrent = beginContactAction();
    setExporting(true);
    setExportSuccess(false);
    try {
      const bytes = await onExportContact(effectiveExportKey);
      if (bytes && bytes.length > 0) {
        const url = formatMeshCoreContactUrl(bytes);
        // The copy itself still happens after a contact switch: the user asked
        // to export *this* contact and is presumably about to paste it. Only
        // the on-screen confirmation is suppressed, since that would otherwise
        // appear on the newly-selected contact's card.
        try {
          if (!(await copyTextToClipboard(url))) throw new Error('Clipboard copy failed');
        } catch {
          window.prompt(
            t('meshcore.contact_details.export_contact_copy_fallback', 'Copy this meshcore:// URL:'),
            url,
          );
        }
        if (isCurrent()) {
          setExportSuccess(true);
          window.setTimeout(() => setExportSuccess(false), 2200);
        }
      }
    } finally {
      if (isCurrent()) setExporting(false);
    }
  };

  const handleGetNeighbours = async () => {
    if (neighboursFetchActions) {
      if (neighboursFetch.running) return;
      await neighboursFetch.start(publicKey);
      return;
    }
    if (!onGetNeighbours || neighboursLoading) return;
    const isCurrent = beginContactAction();
    setNeighboursLoading(true);
    setNeighboursData(null);
    try {
      const result = await onGetNeighbours(publicKey, { count: 20 });
      if (!isCurrent()) return;
      if (result) {
        setNeighboursData({ ...result, fetchedAt: Date.now() });
      }
    } finally {
      if (isCurrent()) setNeighboursLoading(false);
    }
  };

  // What the Neighbours card shows: a paged fetch's neighbours once any have
  // arrived (or it read an empty table), otherwise the stored set.
  const liveFetch = neighboursFetch.fetch && neighboursFetch.fetch.publicKey.toLowerCase() === publicKey.toLowerCase()
    ? neighboursFetch.fetch
    : null;
  const liveHasData = !!liveFetch && (liveFetch.neighbours.length > 0 || liveFetch.outcome === 'complete');
  const shownNeighbours = liveHasData && liveFetch
    ? {
      total: liveFetch.total ?? liveFetch.neighbours.length,
      neighbours: liveFetch.neighbours,
      fetchedAt: undefined as number | undefined,
    }
    : neighboursData;
  const neighboursBusy = neighboursLoading || neighboursFetch.running;

  const getSignalClass = (value: number | undefined): string => {
    if (value === undefined || value === null) return '';
    if (value > 10) return 'signal-good';
    if (value > 0) return 'signal-medium';
    return 'signal-low';
  };

  const formatTimestamp = (ts: number | undefined): string | null => {
    if (ts === undefined || ts === null) return null;
    return formatRelativeTime(ts, timeFormat, dateFormat, false);
  };

  return (
    <div className="node-details-block meshcore-contact-detail-panel">
      <div className="node-details-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
          <h3 className="node-details-title">
            {t('meshcore.contact_details.title', 'Contact Details')}
          </h3>
          <ShowCoverageLink senderId={publicKey.toLowerCase()} />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.25rem' }}>
          {canShowFavoriteButton && (
            <button
              type="button"
              className={`${styles.favoriteButton}${shownFavorite ? ` ${styles.isFavorite}` : ''}`}
              onClick={() => void handleToggleFavorite()}
              disabled={favoriteBusy}
              aria-pressed={shownFavorite}
              title={shownFavorite
                ? t('meshcore.contact_details.favorite_remove', 'Remove from favorites')
                : t('meshcore.contact_details.favorite_add', 'Add to favorites')}
              aria-label={shownFavorite
                ? t('meshcore.contact_details.favorite_remove', 'Remove from favorites')
                : t('meshcore.contact_details.favorite_add', 'Add to favorites')}
            >
              <UiIcon name={shownFavorite ? 'favorite' : 'favoriteOff'} size={18} />
            </button>
          )}
          <button
            className="node-details-toggle"
            onClick={() => setIsCollapsed(prev => !prev)}
            aria-label={isCollapsed
              ? t('meshcore.contact_details.expand', 'Expand contact details')
              : t('meshcore.contact_details.collapse', 'Collapse contact details')}
          >
            <UiIcon name={isCollapsed ? 'chevronDown' : 'chevronUp'} size={15} />
          </button>
        </div>
      </div>
      {favoriteError && (
        <div style={{ color: 'var(--color-error)', fontSize: '0.85em', marginTop: '-10px', marginBottom: '10px' }} role="alert">
          {favoriteError}
        </div>
      )}
      {/* #5349: the radio can't address a node missing from its own contact
          list — say so (visible even when collapsed) and offer to add it. */}
      {isCompanion && contact?.onDevice === false && (
        <MeshCoreNotOnDeviceNotice
          key={publicKey}
          publicKey={publicKey}
          onAddToDevice={onAddToDevice}
          canAdd={canWriteNodes}
        />
      )}
      {!isCollapsed && (
        <div className="node-details-grid">
          {/* Name */}
          <div className="node-detail-card">
            <div className="node-detail-label">
              {t('meshcore.contact_details.name', 'Name')}
            </div>
            <div className="node-detail-value">{name}</div>
          </div>

          {/* Contact / Device Type */}
          {typeof advType === 'number' && (
            <div className="node-detail-card">
              <div className="node-detail-label">
                {t('meshcore.contact_details.type', 'Contact Type')}
              </div>
              <div className="node-detail-value">
                {t(DEVICE_TYPE_KEYS[advType] || 'meshcore.device_type.unknown', 'Unknown')}
              </div>
            </div>
          )}

          {/* Path length (hops) */}
          <div className="node-detail-card">
            <div className="node-detail-label">
              {t('meshcore.contact_details.hops_away', 'Hops Away')}
            </div>
            <div className="node-detail-value">
              {pathKnown
                ? (pathLen === 0
                  ? t('node_details.direct', 'Direct')
                  : t('node_details.hops', { count: pathLen as number }))
                : t('meshcore.contact_details.path_unknown', 'Unknown — next send will flood')}
            </div>
          </div>

          {/* Path bytes (hex chain). Show only when known so the panel
              stays compact for fresh contacts. */}
          {pathKnown && pathLen! > 0 && typeof outPath === 'string' && outPath.length > 0 && (
            <div className="node-detail-card node-detail-card-2col">
              <div className="node-detail-label">
                {t('meshcore.contact_details.path', 'Path')}
              </div>
              <div
                className="node-detail-value"
                title={outPath}
                style={{ fontFamily: 'var(--font-mono, monospace)', wordBreak: 'break-all' }}
              >
                {outPath}
              </div>
            </div>
          )}

          {/* Contact actions — companion-only, write-permission-gated.
              Reset Path is hidden when the route is already unknown so
              users don't fire a no-op CMD_RESET_PATH; Share is always
              available because the device retransmits the stored advert
              regardless of route state. Rendered in one card so the
              actions stay grouped at the bottom of the grid. */}
          {(canShowResetButton || canShowShareButton || canShowEditButton || canShowTraceButton || canShowPingButton || canShowDiscoverButton || canShowRemoveButton || canShowExportButton || canShowQrButton || canShowNeighboursButton) &&
            (canShowShareButton || canShowEditButton || canShowTraceButton || canShowPingButton || canShowDiscoverButton || canShowRemoveButton || canShowExportButton || canShowQrButton || canShowNeighboursButton || pathKnown) && (
            <div className="node-detail-card node-detail-card-2col">
              <div className="node-detail-label">
                {t('meshcore.contact_details.actions_label', 'Actions')}
              </div>
              <div className="node-detail-value" style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                {canShowResetButton && pathKnown && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleResetPath}
                    disabled={resetting || receiveOnly}
                    title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : undefined}
                    aria-label={t('meshcore.contact_details.reset_path_button', 'Reset Path')}
                  >
                    {resetting
                      ? t('meshcore.contact_details.reset_path_running', 'Resetting…')
                      : t('meshcore.contact_details.reset_path_button', 'Reset Path')}
                  </button>
                )}
                {canShowShareButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleShareContact}
                    disabled={sharing || receiveOnly}
                    title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : undefined}
                    aria-label={t('meshcore.contact_details.share_contact_button', 'Share Contact')}
                  >
                    {sharing
                      ? t('meshcore.contact_details.share_contact_running', 'Sharing…')
                      : t('meshcore.contact_details.share_contact_button', 'Share Contact')}
                  </button>
                )}
                {canShowEditButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={openEditor}
                    aria-label={t('meshcore.contact_details.edit_path_button', 'Define Path…')}
                  >
                    {t('meshcore.contact_details.edit_path_button', 'Define Path…')}
                  </button>
                )}
                {canShowEditButton && onSuggestPath && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleSuggestPath}
                    disabled={suggest?.loading}
                    title={t('meshcore.suggested_path.button_hint', 'Find a short, reliable path from the routes MeshMonitor has heard. Sends nothing.')}
                  >
                    {t('meshcore.suggested_path.button', 'Suggest Path')}
                  </button>
                )}
                {canShowTraceButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleTracePath}
                    disabled={tracing || receiveOnly}
                    title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : undefined}
                    aria-label={t('meshcore.contact_details.trace_path_button', 'Trace Path')}
                  >
                    {tracing
                      ? t('meshcore.contact_details.trace_path_running', 'Tracing…')
                      : t('meshcore.contact_details.trace_path_button', 'Trace Path')}
                  </button>
                )}
                {canShowTraceButton && (
                  <label
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.85em' }}
                    title={t(
                      'meshcore.contact_details.trace_auto_return_hint',
                      'Bring the trace back along the same path, for SNR in both directions. Repeaters and room servers are traced through; for a companion the trace turns at the last repeater. Uses about twice the airtime.',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={traceAutoReturn}
                      disabled={tracing}
                      onChange={(e) => toggleTraceAutoReturn(e.target.checked)}
                    />
                    {t('meshcore.contact_details.trace_auto_return', 'Auto return path')}
                  </label>
                )}
                {canShowPingButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handlePingZeroHop}
                    disabled={pinging || receiveOnly}
                    title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : t(
                      'meshcore.contact_details.ping_zero_hop_hint',
                      'Send a zero-hop trace. A reply means this node is in direct radio range (repeaters and room servers only — companions do not repeat traces).',
                    )}
                    aria-label={t('meshcore.contact_details.ping_zero_hop_button', 'Ping (0 hop)')}
                  >
                    <UiIcon name="radioSignal" size={14} />
                    {' '}
                    {pinging
                      ? t('meshcore.contact_details.ping_zero_hop_running', 'Pinging…')
                      : t('meshcore.contact_details.ping_zero_hop_button', 'Ping (0 hop)')}
                  </button>
                )}
                {canShowDiscoverButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleDiscoverPath}
                    disabled={discovering || receiveOnly}
                    title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : undefined}
                    aria-label={t('meshcore.contact_details.discover_path_button', 'Discover Path')}
                  >
                    {discoverState.phase === 'waiting'
                      ? t('meshcore.contact_details.discover_path_countdown', 'Discovering… {{seconds}}s', { seconds: discoverSecondsLeft })
                      : discoverState.phase === 'sending'
                        ? t('meshcore.contact_details.discover_path_running', 'Discovering…')
                        : t('meshcore.contact_details.discover_path_button', 'Discover Path')}
                  </button>
                )}
                {canShowExportButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleExportContact}
                    disabled={exporting || exportNotOnDevice}
                    title={exportNotOnDeviceTitle}
                    aria-label={t('meshcore.contact_details.export_contact_button', 'Export')}
                  >
                    {exporting
                      ? t('meshcore.contact_details.export_contact_running', 'Exporting…')
                      : t('meshcore.contact_details.export_contact_button', 'Export')}
                  </button>
                )}
                {canShowQrButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => setQrModalOpen(true)}
                    aria-haspopup="dialog"
                    aria-label={t('meshcore.contact_qr.button', 'QR Code')}
                  >
                    <UiIcon name="qrCode" size={14} />{' '}
                    {t('meshcore.contact_qr.button', 'QR Code')}
                  </button>
                )}
                {canShowNeighboursButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleGetNeighbours}
                    disabled={neighboursBusy || receiveOnly}
                    title={receiveOnly ? t('meshcore.receive_only.control_tooltip', 'Receive-only mode is on for this MeshCore source. Turn it off in MeshCore Settings to use this.') : undefined}
                    aria-label={t('meshcore.contact_details.neighbours_button', 'Neighbours')}
                  >
                    {neighboursBusy
                      ? t('meshcore.contact_details.neighbours_loading', 'Loading…')
                      : t('meshcore.contact_details.neighbours_button', 'Neighbours')}
                  </button>
                )}
                {canShowRemoveButton && (
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={handleRemoveContact}
                    disabled={removing}
                    style={{ color: 'var(--color-error)' }}
                    aria-label={t('meshcore.contact_details.remove_contact_button', 'Remove')}
                  >
                    {removing
                      ? t('meshcore.contact_details.remove_contact_running', 'Removing…')
                      : t('meshcore.contact_details.remove_contact_button', 'Remove')}
                  </button>
                )}
                {resetError && (
                  <span style={{ color: 'var(--color-error)' }} role="alert">{resetError}</span>
                )}
                {shareError && (
                  <span style={{ color: 'var(--color-error)' }} role="alert">{shareError}</span>
                )}
                {removeError && (
                  <span style={{ color: 'var(--color-error)' }} role="alert">{removeError}</span>
                )}
                {shareSuccess && (
                  <span style={{ color: 'var(--color-success)' }} role="status">
                    {t('meshcore.contact_details.share_contact_success', 'Advert broadcast.')}
                  </span>
                )}
                {exportSuccess && (
                  <span style={{ color: 'var(--color-success)' }} role="status">
                    {t('meshcore.contact_details.export_contact_success', 'Copied to clipboard.')}
                  </span>
                )}
                {traceError && (
                  <span style={{ color: 'var(--color-error)' }} role="alert">{traceError}</span>
                )}
                {discoverState.phase === 'success' && (
                  <span className={styles.discoverSuccess} role="status">
                    {t('meshcore.contact_details.discover_path_success', 'Path updated — {{hops}}', {
                      hops: discoverState.hops === 0
                        ? t('node_details.direct', 'Direct')
                        : t('node_details.hops', { count: discoverState.hops }),
                    })}
                  </span>
                )}
                {discoverState.phase === 'timeout' && (
                  <span className={styles.discoverNoResponse} role="status">
                    {t('meshcore.contact_details.discover_path_no_response', 'No response from {{name}}', { name })}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Suggested path (#6634) */}
          {suggest && (
            <MeshCoreSuggestedPathCard
              contactName={name}
              data={suggest.data}
              loading={suggest.loading}
              error={suggest.error}
              applying={suggestApplying}
              onApply={applySuggestedPath}
              onEdit={editSuggestedPath}
              onClose={() => setSuggest(null)}
            />
          )}

          {/* Zero-hop ping result (#4393). A reply proves a direct RF link;
              a failure is reported verbatim from the server so "out of range"
              reads differently from "not a Companion". */}
          {pingResult && (
            <div className="node-detail-card node-detail-card-2col">
              <div className="node-detail-label">
                {t('meshcore.contact_details.ping_zero_hop_results', 'Zero-Hop Ping')}
              </div>
              <div className="node-detail-value" role="status">
                {pingResult.ok ? (
                  <span style={{ color: 'var(--color-success)' }}>
                    {t('meshcore.contact_details.ping_zero_hop_direct', 'Direct — in range')}
                    {' · '}
                    {t('meshcore.contact_details.ping_zero_hop_rtt', 'RTT')} {pingResult.rttMs} ms
                    {pingResult.snrToTarget !== null && (
                      <>
                        {' · '}
                        {t('meshcore.contact_details.ping_zero_hop_snr_out', 'SNR at node')}{' '}
                        <span className={getSignalClass(pingResult.snrToTarget)}>
                          {pingResult.snrToTarget.toFixed(2)} dB
                        </span>
                      </>
                    )}
                    {' · '}
                    {t('meshcore.contact_details.ping_zero_hop_snr_in', 'SNR here')}{' '}
                    <span className={getSignalClass(pingResult.snrFromTarget)}>
                      {pingResult.snrFromTarget.toFixed(2)} dB
                    </span>
                  </span>
                ) : (
                  <span style={{ color: 'var(--color-error)' }}>{pingResult.error}</span>
                )}
              </div>
            </div>
          )}

          {/* Trace Path results */}
          {traceResult && (
            <div className="node-detail-card node-detail-card-2col">
              <div className="node-detail-label">
                {t('meshcore.contact_details.trace_path_results', 'Trace Path Results')}
              </div>
              <div className="node-detail-value">
                <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font-mono, monospace)', fontSize: '0.9em' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--color-surface-hover)' }}>
                      <th style={{ textAlign: 'left', padding: '0.25rem 0.5rem' }}>
                        {t('meshcore.contact_details.trace_hop', 'Hop')}
                      </th>
                      <th style={{ textAlign: 'left', padding: '0.25rem 0.5rem' }}>
                        {t('meshcore.contact_details.trace_hash', 'Hash')}
                      </th>
                      <th style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>
                        {t('meshcore.contact_details.trace_snr', 'SNR')}
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {(() => {
                      const pathHashes = traceResult.path ?? outPath?.split(',') ?? [];
                      return traceResult.hops.map((hop) => (
                        <tr key={hop.index}>
                          <td style={{ padding: '0.25rem 0.5rem' }}>{hop.index + 1}</td>
                          <td style={{ padding: '0.25rem 0.5rem' }}>{pathHashes[hop.index] ?? '??'}</td>
                          <td style={{ padding: '0.25rem 0.5rem', textAlign: 'right' }}
                              className={getSignalClass(hop.snr)}>
                            {hop.snr.toFixed(2)} dB
                          </td>
                        </tr>
                      ));
                    })()}
                    <tr style={{ borderTop: '1px solid var(--color-surface-hover)' }}>
                      <td style={{ padding: '0.25rem 0.5rem' }} colSpan={2}>
                        {t('meshcore.contact_details.trace_destination', 'Destination')}
                      </td>
                      <td style={{ padding: '0.25rem 0.5rem', textAlign: 'right' }}
                          className={getSignalClass(traceResult.lastSnr)}>
                        {traceResult.lastSnr.toFixed(2)} dB
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Trace Path map (#6260): live result, else the newest stored trace */}
          <MeshCoreTracePathMap
            sourceId={sourceId}
            contact={contact}
            contacts={repeaters ?? []}
            traceResult={traceResult}
            outPath={outPath}
          />

          {/* Paged neighbour fetch progress (#5413) */}
          {(liveFetch || neighboursFetch.startError) && (
            <div className="node-detail-card node-detail-card-2col">
              {liveFetch && (
                <MeshCoreNeighboursFetchProgress fetch={liveFetch} onCancel={() => void neighboursFetch.cancel()} />
              )}
              {neighboursFetch.startError && (
                <div style={{ color: 'var(--color-error)', fontSize: '0.85rem' }} role="alert">
                  {neighboursFetch.startError.txDisabled
                    ? t('meshcore.receive_only.blocked_toast', 'Receive-only mode is on for this MeshCore source — nothing was sent.')
                    : neighboursFetch.startError.message}
                </div>
              )}
            </div>
          )}

          {/* Neighbours results */}
          {shownNeighbours && (
            <div className="node-detail-card node-detail-card-2col">
              <div className="node-detail-label">
                {t('meshcore.contact_details.neighbours_results', 'Neighbours')}
                {' '}
                {shownNeighbours.neighbours.length < shownNeighbours.total
                  ? t('meshcore.contact_details.neighbours_partial', '({{shown}} of {{total}} total)', {
                    shown: shownNeighbours.neighbours.length,
                    total: shownNeighbours.total,
                  })
                  : `(${shownNeighbours.total} ${t('meshcore.contact_details.neighbours_total', 'total')})`}
                {shownNeighbours.fetchedAt && (
                  <span style={{ fontSize: '0.8em', opacity: 0.6, marginLeft: '0.5rem' }}>
                    {formatRelativeTime(shownNeighbours.fetchedAt, timeFormat, dateFormat)}
                  </span>
                )}
              </div>
              <div className="node-detail-value">
                {shownNeighbours.neighbours.length === 0 ? (
                  <span style={{ opacity: 0.7 }}>
                    {t('meshcore.contact_details.neighbours_none', 'No neighbours reported.')}
                  </span>
                ) : (
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontFamily: 'var(--font-mono, monospace)', fontSize: '0.9em' }}>
                    <thead>
                      <tr style={{ borderBottom: '1px solid var(--color-surface-hover)' }}>
                        <th style={{ textAlign: 'left', padding: '0.25rem 0.5rem' }}>
                          {t('meshcore.contact_details.neighbours_name', 'Node')}
                        </th>
                        <th style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>
                          {t('meshcore.contact_details.neighbours_snr', 'SNR')}
                        </th>
                        <th style={{ textAlign: 'right', padding: '0.25rem 0.5rem' }}>
                          {t('meshcore.contact_details.neighbours_heard', 'Last Heard')}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {shownNeighbours.neighbours.map((n, i) => (
                        <tr key={i}>
                          <td style={{ padding: '0.25rem 0.5rem' }} title={n.publicKeyPrefix}>
                            {n.name || n.publicKeyPrefix}
                          </td>
                          <td style={{ padding: '0.25rem 0.5rem', textAlign: 'right' }}
                              className={getSignalClass(n.snr)}>
                            {n.snr.toFixed(2)} dB
                          </td>
                          <td style={{ padding: '0.25rem 0.5rem', textAlign: 'right' }}>
                            {n.heardSecondsAgo < 60
                              ? `${n.heardSecondsAgo}s ago`
                              : n.heardSecondsAgo < 3600
                                ? `${Math.floor(n.heardSecondsAgo / 60)}m ago`
                                : `${Math.floor(n.heardSecondsAgo / 3600)}h ago`}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          )}

          {/* RSSI */}
          {typeof rssi === 'number' && (
            <div className="node-detail-card">
              <div className="node-detail-label">{t('node_details.signal_rssi', 'Signal (RSSI)')}</div>
              <div className="node-detail-value">{`${rssi} dBm`}</div>
            </div>
          )}

          {/* SNR */}
          {typeof snr === 'number' && (
            <div className="node-detail-card">
              <div className="node-detail-label">{t('node_details.signal_snr', 'Signal (SNR)')}</div>
              <div className={`node-detail-value ${getSignalClass(snr)}`}>
                {`${snr.toFixed(1)} dB`}
              </div>
            </div>
          )}

          {/* Battery (#6600): voltage plus a chemistry-based estimate */}
          {batteryVolts != null && (
            <div className="node-detail-card" data-testid="meshcore-battery">
              <div className="node-detail-label">{t('node_details.battery', 'Battery')}</div>
              <div className="node-detail-value">
                {estimatedBattery != null && (
                  <span title={t('nodes.battery_estimated', 'Estimated from voltage and battery chemistry')}>~{estimatedBattery}% </span>
                )}
                <span className="node-detail-secondary">({batteryVolts.toFixed(2)}V)</span>
              </div>
            </div>
          )}
          <BatteryChemistrySelect nodeId={publicKey} canEdit={canEditBatteryChemistry} />

          {/* Last Seen */}
          {typeof lastSeen === 'number' && (
            <div className="node-detail-card">
              <div className="node-detail-label">{t('node_details.last_heard', 'Last Heard')}</div>
              <div className="node-detail-value">{formatTimestamp(lastSeen)}</div>
            </div>
          )}

          {/* First Heard (#5390) */}
          {typeof firstHeard === 'number' && (
            <div className="node-detail-card" data-testid="meshcore-first-heard">
              <div className="node-detail-label">{t('node_details.first_heard', 'First Heard')}</div>
              <div className="node-detail-value">{formatTimestamp(firstHeard)}</div>
            </div>
          )}

          {/* Advert signature (P7a #6254): null = never checked, never "Failed" */}
          <div className="node-detail-card" data-testid="meshcore-advert-signature">
            <div className="node-detail-label">{t('meshcore.advert_signature', 'Advert signature')}</div>
            <div className="node-detail-value">
              {contact?.advertSignatureVerified === true
                ? t('meshcore.advert_signature_verified', 'Verified')
                : contact?.advertSignatureVerified === false
                  ? t('meshcore.advert_signature_failed', 'Failed')
                  : t('meshcore.advert_signature_unchecked', 'Not checked')}
            </div>
          </div>

          {/* Clock offset (#6281): only while the security scan flags the node */}
          {typeof contact?.clockOffsetSeconds === 'number' && (
            <div className="node-detail-card" data-testid="meshcore-clock-offset">
              <div className="node-detail-label">{t('meshcore.clock_offset', 'Clock offset')}</div>
              <div className="node-detail-value">
                {isClockNotSet(contact.clockOffsetSeconds)
                  ? t('security.clock_not_set', 'Clock not set')
                  : `${formatCompactSpan(contact.clockOffsetSeconds)} ${
                      contact.clockOffsetSeconds >= 0
                        ? t('meshcore.clock_offset_behind', 'behind')
                        : t('meshcore.clock_offset_ahead', 'ahead')
                    }`}
              </div>
            </div>
          )}

          {/* Last Advert */}
          {typeof lastAdvert === 'number' && (
            <div className="node-detail-card">
              <div className="node-detail-label">
                {t('meshcore.contact_details.last_advert', 'Last Advert')}
              </div>
              <div className="node-detail-value">
                {formatTimestamp(meshcoreLastHeardMs({ lastAdvert }) ?? undefined)}
              </div>
            </div>
          )}

          {/* Position */}
          {hasPosition && (
            <div className="node-detail-card">
              <div className="node-detail-label">
                {t('meshcore.contact_details.position', 'Position')}
              </div>
              <div className="node-detail-value">
                {`${latitude!.toFixed(5)}, ${longitude!.toFixed(5)}`}
              </div>
              {canShowOnMap && (
                <button
                  type="button"
                  className={`${styles.overrideButton} ${styles.showOnMapButton}`}
                  onClick={() => onShowOnMap!(publicKey)}
                  title={t('messages.show_on_map_title', 'Show this node on the map')}
                >
                  <UiIcon name="map" size={14} />
                  {t('messages.show_on_map', 'Show on Map')}
                </button>
              )}
              {contact?.positionIsOverride && (
                <div className={styles.overrideNote}>
                  <UiIcon name="location" size={12} />
                  {contact.positionOverrideIsPrivate
                    ? t('meshcore.contact_details.position_override_private', 'Location override (private)')
                    : t('meshcore.contact_details.position_override_active', 'Location override')}
                </div>
              )}
              {/* #5363: the coords above are the mirror of what the node sent. */}
              {contact?.positionSignFlipCorrected
                && contact.reportedLatitude != null
                && contact.reportedLongitude != null && (
                <SignFlipNotice
                  reportedLatitude={contact.reportedLatitude}
                  reportedLongitude={contact.reportedLongitude}
                />
              )}
            </div>
          )}

          {/* Location override (#5842) */}
          {canShowOverrideButton && (
            <div className="node-detail-card">
              <div className="node-detail-label">
                {t('meshcore.contact_details.location_override', 'Location Override')}
              </div>
              <div className="node-detail-value">
                <button
                  type="button"
                  className={styles.overrideButton}
                  onClick={() => setOverrideModalOpen(true)}
                >
                  <UiIcon name="location" size={14} />
                  {t('meshcore.contact_details.override_location', 'Override location')}
                </button>
              </div>
            </div>
          )}

          {/* Public Key */}
          <div className="node-detail-card node-detail-card-2col">
            <div className="node-detail-label">{t('meshcore.public_key', 'Public Key')}</div>
            <div className="node-detail-value node-detail-public-key" title={publicKey}>
              {publicKey}
            </div>
          </div>
        </div>
      )}

      {/* Name history (#5862) — renders nothing until the node is renamed. */}
      <NodeNameHistory
        nodeId={publicKey}
        currentName={contact?.advName || contact?.name || null}
        timeFormat={timeFormat}
        dateFormat={dateFormat}
      />

      {editorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('meshcore.contact_details.edit_path_dialog_title', 'Edit forwarding path')}
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(0,0,0,0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
          }}
          onClick={(e) => { if (e.target === e.currentTarget && !editorSaving) setEditorOpen(false); }}
        >
          <div
            style={{
              background: 'var(--color-bg)',
              color: 'var(--color-text)',
              padding: '1.25rem 1.5rem',
              borderRadius: '8px',
              maxWidth: '32rem',
              width: '90%',
              boxShadow: '0 4px 20px rgba(0,0,0,0.5)',
            }}
          >
            <h3 style={{ marginTop: 0 }}>
              {t('meshcore.contact_details.edit_path_dialog_title', 'Define forwarding path')}
            </h3>
            <p style={{ marginBottom: '0.75rem' }}>
              {t(
                'meshcore.contact_details.edit_path_dialog_hint',
                'Build the route to this contact by adding repeater hops in order, from your node outward. An empty path is a zero-hop direct send (0..64 hops).',
              )}
            </p>
            <div
              style={{
                background: 'var(--color-surface)',
                color: 'var(--color-warning)',
                padding: '0.6rem 0.8rem',
                borderRadius: '4px',
                marginBottom: '0.75rem',
                fontSize: '0.9em',
              }}
              role="alert"
            >
              {t(
                'meshcore.contact_details.edit_path_warning',
                'Manual paths bypass auto-discovery. Stale hops silently drop direct sends until the next flood. Use "Reset Path" instead if you just want to re-discover.',
              )}
            </div>

            {/* Per-hop hash width (1/2/3 bytes). Changing it clears the
                current hops since the hex hashes are width-specific. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
              <label htmlFor="mc-path-hash-bytes">
                {t('meshcore.contact_details.edit_path_hash_width', 'Hop hash width:')}
              </label>
              <select
                id="mc-path-hash-bytes"
                aria-label={t('meshcore.contact_details.edit_path_hash_width', 'Hop hash width:')}
                value={editorHashBytes}
                disabled={editorSaving}
                onChange={(e) => changeHashBytes(Number(e.target.value) as 1 | 2 | 3)}
                style={{ padding: '0.4rem', boxSizing: 'border-box' }}
              >
                <option value={1}>{t('meshcore.contact_details.edit_path_hash_1', '1 byte (default)')}</option>
                <option value={2}>{t('meshcore.contact_details.edit_path_hash_2', '2 bytes')}</option>
                <option value={3}>{t('meshcore.contact_details.edit_path_hash_3', '3 bytes')}</option>
              </select>
            </div>

            {/* Ordered hop list */}
            <label style={{ display: 'block', marginBottom: '0.4rem' }}>
              {t('meshcore.contact_details.edit_path_label', 'Path ({{count}} hops):', { count: editorHops.length })}
            </label>
            {editorHops.length === 0 ? (
              <div style={{ fontSize: '0.85em', opacity: 0.7, marginBottom: '0.6rem' }}>
                {t('meshcore.contact_details.edit_path_zero_hops', 'Direct path (no repeater hops).')}
              </div>
            ) : (
              <ol style={{ listStyle: 'none', padding: 0, margin: '0 0 0.6rem' }}>
                {editorHops.map((byte, i) => {
                  const resolved = resolveHop(byte, hopOptions);
                  return (
                    <li
                      key={`${byte}-${i}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        padding: '0.35rem 0.5rem',
                        marginBottom: '0.25rem',
                        background: 'var(--color-surface)',
                        borderRadius: '4px',
                      }}
                    >
                      <span style={{ opacity: 0.6, minWidth: '1.4rem' }}>{i + 1}.</span>
                      <span style={{ flex: 1 }}>
                        {resolved.label}
                        <span style={{ opacity: 0.6, fontFamily: 'var(--font-mono, monospace)', marginLeft: '0.4rem' }}>
                          (0x{byte})
                        </span>
                      </span>
                      <button type="button" className="btn-secondary" disabled={editorSaving || i === 0}
                        aria-label={t('meshcore.contact_details.edit_path_move_up', 'Move hop up')}
                        onClick={() => moveHop(i, -1)} style={{ padding: '0.1rem 0.4rem' }}><UiIcon name="chevronUp" size={14} /></button>
                      <button type="button" className="btn-secondary" disabled={editorSaving || i === editorHops.length - 1}
                        aria-label={t('meshcore.contact_details.edit_path_move_down', 'Move hop down')}
                        onClick={() => moveHop(i, 1)} style={{ padding: '0.1rem 0.4rem' }}><UiIcon name="chevronDown" size={14} /></button>
                      <button type="button" className="btn-secondary" disabled={editorSaving}
                        aria-label={t('meshcore.contact_details.edit_path_remove_hop', 'Remove hop')}
                        onClick={() => removeHop(i)} style={{ padding: '0.1rem 0.4rem' }}><UiIcon name="close" size={14} /></button>
                    </li>
                  );
                })}
              </ol>
            )}

            {/* Add a repeater hop by name */}
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.5rem', flexWrap: 'wrap' }}>
              <select
                aria-label={t('meshcore.contact_details.edit_path_add_repeater_aria', 'Add repeater hop')}
                disabled={editorSaving || editorHops.length >= maxHops}
                value=""
                onChange={(e) => { if (e.target.value) addHop(e.target.value); }}
                style={{ flex: 1, minWidth: '12rem', padding: '0.45rem', boxSizing: 'border-box' }}
              >
                <option value="">
                  {hopOptions.length === 0
                    ? t('meshcore.contact_details.edit_path_no_repeaters', 'No known repeaters')
                    : t('meshcore.contact_details.edit_path_add_repeater', '+ Add repeater hop…')}
                </option>
                {hopOptions.map((o) => (
                  <option key={o.publicKey} value={o.hopByte}>
                    {o.name} (0x{o.hopByte})
                  </option>
                ))}
              </select>
            </div>

            {/* Add a raw byte for a repeater you haven't met */}
            <div style={{ display: 'flex', gap: '0.5rem', marginBottom: '0.75rem', alignItems: 'center' }}>
              <input
                type="text"
                value={customByte}
                onChange={(e) => setCustomByte(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addCustomHop(); } }}
                disabled={editorSaving || editorHops.length >= maxHops}
                placeholder={t('meshcore.contact_details.edit_path_custom_byte', 'or hex byte (a3)')}
                style={{ width: '8rem', padding: '0.45rem', fontFamily: 'var(--font-mono, monospace)', boxSizing: 'border-box' }}
              />
              <button type="button" className="btn-secondary" onClick={addCustomHop}
                disabled={editorSaving || editorHops.length >= maxHops || customByte.trim() === ''}>
                {t('meshcore.contact_details.edit_path_add_byte', 'Add')}
              </button>
            </div>
            {editorError && (
              <div style={{ color: 'var(--color-error)', marginBottom: '0.75rem' }} role="alert">
                {editorError}
              </div>
            )}
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => setEditorOpen(false)}
                disabled={editorSaving}
              >
                {t('meshcore.contact_details.edit_path_cancel', 'Cancel')}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={handleSaveEditor}
                disabled={editorSaving}
              >
                {editorSaving
                  ? t('meshcore.contact_details.edit_path_saving', 'Saving…')
                  : t('meshcore.contact_details.edit_path_save', 'Save Path')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* #5722: per-link SNR from traces this source heard. Hidden without
          traceroute:read or when there is no history. */}
      <MeshCoreTraceSnrCard sourceId={sourceId} publicKey={publicKey} contacts={repeaters} localPublicKey={selfPublicKey}
        canClear={canClearTraceSnr} onCleared={() => setTraceSnrReloadKey((n) => n + 1)} />
      {/* #5765: the same data as full-size charts, one per link direction. */}
      <MeshCoreTraceSnrCharts sourceId={sourceId} publicKey={publicKey} contacts={repeaters} localPublicKey={selfPublicKey}
        reloadKey={traceSnrReloadKey} />
      {/* #6948: SNR history of the neighbours this repeater reported. */}
      {contact?.advType === 2 && <MeshCoreNeighborSnrCharts sourceId={sourceId} publicKey={publicKey} />}

      {/* Direct RF (#6210): signed zero-hop adverts this companion heard.
          Renders nothing without a source or on an error. Sends nothing. */}
      <DirectRfSection sourceId={sourceId} nodeKey={publicKey} timeFormat={timeFormat} dateFormat={dateFormat} />

      {/* Link history (#6262): the shared Meshtastic graph components, fed by the
          MeshCore read-side adapter in the same telemetry endpoints. */}
      {sourceId && (
        <div className={styles.linkHistory}>
          <button
            type="button"
            className={styles.linkHistoryToggle}
            aria-expanded={linkHistoryOpen}
            onClick={() => setLinkHistoryOpen((o) => !o)}
          >
            <UiIcon name={linkHistoryOpen ? 'chevronUp' : 'chevronDown'} size={14} />
            {' '}
            {t('meshcore.contact.link_history', 'Link history')}
          </button>
          {linkHistoryOpen && (
            <div className={styles.linkHistoryBody}>
              <SignalTrendBadge nodeId={publicKey} sourceId={sourceId} />
              <SmartHopsGraphs
                nodeId={publicKey}
                sourceId={sourceId}
                allowFavorite={false}
                telemetryHours={telemetryVisualizationHours ?? 24}
              />
              <LinkQualityGraph
                nodeId={publicKey}
                sourceId={sourceId}
                allowFavorite={false}
                telemetryHours={telemetryVisualizationHours ?? 24}
              />
            </div>
          )}
        </div>
      )}

      {onSetRemoteCli && canWriteConfig && isCompanion && advType === 1 && (() => {
        const allowed = ((contact?.flags ?? 0) & CONTACT_FLAG_REMOTE_CLI) !== 0;
        const notOnDevice = contact?.onDevice === false;
        const unavailable = !localNativeCli || notOnDevice;
        const title = !localNativeCli
          ? t('meshcore.remote_cli.needs_firmware', 'Needs firmware 1.18.0 or later on this radio.')
          : notOnDevice
            ? t('meshcore.not_on_device.control_tooltip', "This node is not in the radio's contact list. Add it to the radio first.")
            : undefined;
        const toggle = async (next: boolean) => {
          const stillCurrent = beginContactAction();
          setRemoteCliBusy(true);
          setRemoteCliError(null);
          const err = await onSetRemoteCli(publicKey, next);
          setRemoteCliBusy(false);
          if (stillCurrent()) setRemoteCliError(err);
        };
        return (
          <div className={companionCliStyles.permission} data-testid="remote-cli-permission">
            <h4 className={companionCliStyles.permissionTitle}>
              {t('meshcore.remote_cli.title', 'Remote CLI')}
            </h4>
            <label className={companionCliStyles.toggle} title={title}>
              <input
                type="checkbox"
                checked={allowed}
                disabled={unavailable || remoteCliBusy}
                onChange={e => { void toggle(e.target.checked); }}
              />
              {t('meshcore.remote_cli.allow', 'Allow this contact to run CLI commands on this radio')}
            </label>
            <p className={companionCliStyles.warning}>
              {t(
                'meshcore.remote_cli.warning',
                'This contact could run any command on this radio, including reboot and radio settings, and every command makes this radio reply over the air.',
              )}
            </p>
            {remoteCliError && <p className={companionCliStyles.error} role="alert">{remoteCliError}</p>}
          </div>
        );
      })()}

      {remoteAdminActions
        && canRemoteAdmin
        && isCompanion
        && localNativeCli
        && advType === 1 && (
        <MeshCoreCompanionRemoteConsole
          publicKey={publicKey}
          contactName={name}
          actions={remoteAdminActions}
          receiveOnly={receiveOnly}
          notOnDevice={contact?.onDevice === false}
        />
      )}

      {remoteAdminActions
        && canRemoteAdmin
        && isCompanion
        && (advType === 2 || advType === 3) && (
        <MeshCoreRemoteConsole
          publicKey={publicKey}
          contactName={name}
          actions={remoteAdminActions}
          receiveOnly={receiveOnly}
          notOnDevice={contact?.onDevice === false}
          isRepeater={advType === 2}
          pathHops={pathKnown ? (pathLen as number) : null}
          radio={localRadio ?? null}
        />
      )}

      {canShowOverrideButton && (
        <PositionOverrideModal
          protocol="meshcore"
          isOpen={overrideModalOpen}
          selectedNode={{ nodeNum: 0, user: { id: publicKey, longName: name } }}
          onClose={() => setOverrideModalOpen(false)}
          onSave={(_nodeNum, data) => onSetPositionOverride!(publicKey, data)}
          getNodeName={() => name}
        />
      )}

      {canShowQrButton && (
        <MeshCoreContactQrModal
          isOpen={qrModalOpen}
          onClose={() => setQrModalOpen(false)}
          contactName={qrName}
          exportKey={effectiveExportKey}
          displayPublicKey={publicKey}
          advType={qrAdvType}
          onExport={canShowExportButton && !exportNotOnDevice ? onExportContact : undefined}
        />
      )}
    </div>
  );
};
