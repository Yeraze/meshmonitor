/**
 * Shared (de)serialization for mqtt_bridge source `config` blobs.
 *
 * Used by BOTH the source create/edit modal (`DashboardPage.tsx`) and the
 * dedicated bridge Configuration page (`MqttBridgeConfigurationView.tsx`) so
 * the two editors can never drift on how a bridge config is shaped.
 *
 * `buildBridgeConfig` merges over a `base` config (the existing source blob on
 * edit) so an editor that doesn't render every field — e.g. the modal, which
 * has no publish-filter or topic-rewrite inputs — leaves those keys intact
 * instead of clobbering them. Fields are only authoritatively managed when the
 * caller supplies the corresponding form value:
 *  - `uplinkTopicMode` undefined  → preserve `base.uplinkFilters`
 *  - `downlinkRewrite`/`uplinkRewrite` undefined → preserve the rewrite keys
 *
 * Passwords are never echoed back: upstream is rebuilt from the form, and an
 * empty password serializes to `undefined` (dropped by JSON) so the server's
 * `preserveSourceCredentials` round-trips the stored value.
 */

import {
  isValidLookupRetentionDays,
  resolveLookupRetentionDays,
  LOOKUP_RETENTION_DEFAULT_DAYS,
  LOOKUP_RETENTION_MIN_DAYS,
  LOOKUP_RETENTION_MAX_DAYS,
  MAX_ADDITIONAL_UPSTREAMS,
} from '../../utils/lookupOnlySource';

export { MAX_ADDITIONAL_UPSTREAMS };

export type BridgeMode = 'bidirectional' | 'publish_only' | 'subscribe_only';
export type BridgeForwardingMode = 'per_gateway' | 'single';

/** Off = no publish topic filter; block/allow map to uplinkFilters.topics.{block,allow}. */
export type UplinkTopicMode = 'off' | 'block' | 'allow';

export const BRIDGE_MODES: readonly BridgeMode[] = [
  'bidirectional',
  'publish_only',
  'subscribe_only',
];
export const BRIDGE_FORWARDING_MODES: readonly BridgeForwardingMode[] = [
  'per_gateway',
  'single',
];

export interface BridgeGeoStrings {
  minLat: string;
  maxLat: string;
  minLng: string;
  maxLng: string;
}

export interface BridgeRewriteStrings {
  from: string;
  to: string;
}

/**
 * #6800 Phase 2B: one additional upstream broker row of a lookup-only bridge.
 * `password` '' on edit means "keep the stored password" (server-side merge,
 * matched by broker URL).
 */
export interface BridgeUpstreamStrings {
  url: string;
  username: string;
  password: string;
  clientId: string;
}

export function emptyUpstreamRow(): BridgeUpstreamStrings {
  return { url: '', username: '', password: '', clientId: '' };
}

export interface BridgeConfigForm {
  brokerId: string;
  url: string;
  username: string;
  /** '' on edit means "keep the stored password" (server-side merge). */
  password: string;
  /** Upstream topics, one per line. */
  subscriptions: string;
  mode: BridgeMode;
  forwardingMode: BridgeForwardingMode;
  ignoreOkToMqtt: boolean;
  /** Keep MeshMonitor's own automation sends off the upstream broker (#5414). */
  dropAutomationUplinks: boolean;
  /** Packets from this bridge are clamped but never raised by the parent broker (#5708). */
  skipRaise: boolean;
  /** Uplink packets another bridge on the parent broker brought in (#5013). */
  relayOtherBridges: boolean;
  // Subscribe-side (downlink) filtering.
  useTopicBlock: boolean;
  topicBlock: string;
  useGeo: boolean;
  geo: BridgeGeoStrings;
  // --- Page-only fields. When omitted, `buildBridgeConfig` preserves `base`. ---
  /**
   * Publish-side (uplink) channel allow-list — #3294. Channel *names* (e.g.
   * "LongFast") matched against the decoded ServiceEnvelope channelId. Empty
   * = uplink every channel. This is the primary, reliable publish filter;
   * the topic filter below is the advanced/raw escape hatch.
   */
  uplinkChannels?: string[];
  /** Publish-side (uplink) raw topic filter — advanced. */
  uplinkTopicMode?: UplinkTopicMode;
  uplinkTopics?: string;
  /** #6516: one or more rules per direction. Blank rows are dropped on save. */
  downlinkRewrite?: BridgeRewriteStrings[];
  uplinkRewrite?: BridgeRewriteStrings[];
  /** #6516: uplink to every matching rule instead of the first. */
  uplinkRewriteFanOut?: boolean;
  /**
   * #5893: optional single-mode Client ID (`!xxxxxxxx`). Page-only: when
   * omitted, the stored `upstream.clientId` is kept. Saved only while the
   * forwarding mode is `single`; the server ignores it in `per_gateway`.
   */
  clientId?: string;
  /**
   * #6800: lookup-only reference source (NodeInfo enrichment donor only).
   * Page-only: when omitted, the stored flag is kept.
   */
  lookupOnly?: boolean;
  /** #6800: retention in days, 1–30, as typed. Saved only while `lookupOnly`. */
  lookupRetentionDays?: string;
  /**
   * #6800 Phase 2B: extra brokers, at most {@link MAX_ADDITIONAL_UPSTREAMS}.
   * Page-only: when omitted, the stored list is kept. Saved only while
   * `lookupOnly`; rows with a blank URL are dropped.
   */
  additionalUpstreams?: BridgeUpstreamStrings[];
}

/** #5893: the shape the server accepts for `upstream.clientId`. */
export const BRIDGE_CLIENT_ID_PATTERN = /^!?[0-9a-fA-F]{8}$/;

export interface BridgeConfigError {
  key: string;
  fallback: string;
}

export interface BuildBridgeOptions {
  editing: boolean;
  /** Existing source config to merge over (preserves unmanaged keys). */
  base?: Record<string, any> | null;
}

const GEO_KEYS = ['minLat', 'maxLat', 'minLng', 'maxLng'] as const;

function splitLines(value: string): string[] {
  return value
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
}

function parseGeo(
  useGeo: boolean,
  geo: BridgeGeoStrings,
): { geo?: Record<string, number>; error?: BridgeConfigError } {
  if (!useGeo) return {};
  const out: Record<string, number> = {};
  for (const k of GEO_KEYS) {
    const v = geo[k];
    if (v) {
      const n = Number(v);
      if (Number.isNaN(n)) {
        return {
          error: { key: 'source.form.error_geo_invalid', fallback: 'Geo bounds must be numbers' },
        };
      }
      out[k] = n;
    }
  }
  return { geo: Object.keys(out).length > 0 ? out : undefined };
}

/** Drop the `block`/`allow` arrays from a topics object, keeping any other keys. */
function clearTopicLists(topics: Record<string, any> | undefined): Record<string, any> {
  const { block, allow, ...rest } = topics ?? {};
  void block;
  void allow;
  return rest;
}

/** Read a stored rewrite (legacy single object or a list) as form rows. */
export function rewriteRowsFromConfig(value: unknown): BridgeRewriteStrings[] {
  const list = Array.isArray(value) ? value : value ? [value] : [];
  return list
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object')
    .map((r) => ({
      from: typeof r.from === 'string' ? r.from : '',
      to: typeof r.to === 'string' ? r.to : '',
    }));
}

/** A row with only one of from/to filled in. */
export function hasPartialRewrite(rows: BridgeRewriteStrings[]): boolean {
  return rows.some((r) => !r.from.trim() !== !r.to.trim());
}

/**
 * Write `rows` to `cfg[key]`. Blank rows drop out and no rule deletes the key.
 * One rule is saved as the legacy single object so an older MeshMonitor can
 * still read it; only two or more become a list.
 */
export function setRewriteConfig(
  cfg: Record<string, unknown>,
  key: 'downlinkTopicRewrite' | 'uplinkTopicRewrite',
  rows: BridgeRewriteStrings[],
): void {
  const rules = rows
    .map((r) => ({ from: r.from.trim(), to: r.to.trim() }))
    .filter((r) => r.from && r.to);
  if (rules.length === 0) delete cfg[key];
  else cfg[key] = rules.length === 1 ? rules[0] : rules;
}

function applyRewrite(
  cfg: Record<string, any>,
  key: 'downlinkTopicRewrite' | 'uplinkTopicRewrite',
  rows: BridgeRewriteStrings[] | undefined,
): void {
  if (rows === undefined) return; // unmanaged by this caller — preserve base.
  setRewriteConfig(cfg, key, rows);
}

/**
 * Serialize a bridge form into the `config` blob posted to /api/sources.
 * Returns `{ config }` on success or `{ error }` with a translatable key.
 *
 * Accepts a *partial* form: every field is managed only when the caller
 * supplies it; anything omitted is preserved from `opts.base`. This lets the
 * lightweight create/edit modal post just the basics (broker, URL, creds,
 * subscriptions) while the full Configuration page manages everything — the
 * advanced settings (mode, forwarding, filters, rewrites) survive a modal
 * edit untouched.
 */
export function buildBridgeConfig(
  form: Partial<BridgeConfigForm>,
  opts: BuildBridgeOptions,
): { config?: Record<string, any>; error?: BridgeConfigError } {
  const url = form.url?.trim();
  if (!url) {
    return {
      error: { key: 'source.form.error_mqtt_url_required', fallback: 'Upstream URL is required' },
    };
  }

  // Standalone bridges drop rewrites below, so a half-filled hidden row is no error.
  const attached = form.brokerId !== undefined ? !!form.brokerId : !!opts.base?.brokerSourceId;
  if (
    attached &&
    (hasPartialRewrite(form.downlinkRewrite ?? []) || hasPartialRewrite(form.uplinkRewrite ?? []))
  ) {
    return {
      error: {
        key: 'source.form.error_rewrite_incomplete',
        fallback: 'Both from and to are required when a topic rewrite is set',
      },
    };
  }

  const cfg: Record<string, any> = { ...(opts.base ?? {}) };

  // Parent broker — omit entirely when standalone (issue #3134).
  if (form.brokerId !== undefined) {
    if (form.brokerId) cfg.brokerSourceId = form.brokerId;
    else delete cfg.brokerSourceId;
  }

  // #5893: single-mode Client ID. Kept from base when the caller does not
  // manage it (the modal); dropped outside single mode so a row never carries
  // a stale one.
  const forwardingMode = form.forwardingMode ?? opts.base?.forwardingMode ?? 'per_gateway';
  let clientId: string | undefined =
    form.clientId !== undefined
      ? form.clientId.trim() || undefined
      : typeof opts.base?.upstream?.clientId === 'string'
        ? opts.base.upstream.clientId
        : undefined;
  if (forwardingMode !== 'single') clientId = undefined;
  if (clientId !== undefined && !BRIDGE_CLIENT_ID_PATTERN.test(clientId)) {
    return {
      error: {
        key: 'source.form.error_mqtt_bridge_client_id',
        fallback: 'Client ID must be 8 hex digits, optionally starting with ! (for example !a1b2c3d4)',
      },
    };
  }

  // Upstream is rebuilt fresh (never spread from base — avoids leaking the
  // stored password back through). Empty password => undefined => server keeps.
  cfg.upstream = {
    url,
    username: form.username?.trim() || undefined,
    password: form.password || undefined,
    ...(clientId !== undefined ? { clientId } : {}),
  };

  if (form.subscriptions !== undefined) {
    const subs = splitLines(form.subscriptions);
    cfg.subscriptions = subs.length > 0 ? subs : ['msh/#'];
  }

  // Omit defaults so existing rows stay clean / adopt new defaults on upgrade.
  if (form.mode !== undefined) {
    if (form.mode !== 'bidirectional') cfg.mode = form.mode;
    else delete cfg.mode;
  }
  if (form.forwardingMode !== undefined) {
    if (form.forwardingMode !== 'per_gateway') cfg.forwardingMode = form.forwardingMode;
    else delete cfg.forwardingMode;
  }
  if (form.ignoreOkToMqtt !== undefined) {
    if (form.ignoreOkToMqtt) cfg.ignoreOkToMqtt = true;
    else delete cfg.ignoreOkToMqtt;
  }
  if (form.dropAutomationUplinks !== undefined) {
    if (form.dropAutomationUplinks) cfg.dropAutomationUplinks = true;
    else delete cfg.dropAutomationUplinks;
  }
  if (form.skipRaise !== undefined) {
    if (form.skipRaise) cfg.skipRaise = true;
    else delete cfg.skipRaise;
  }
  if (form.relayOtherBridges !== undefined) {
    if (form.relayOtherBridges) cfg.relayOtherBridges = true;
    else delete cfg.relayOtherBridges;
  }

  // --- Subscribe-side (downlink) filters: manage topics.block / geo only when
  // the caller supplies them; preserve other downlink subkeys (channels/nodes/
  // portnums) and the whole block when neither is managed (modal). ---
  if (form.useTopicBlock !== undefined || form.useGeo !== undefined) {
    const downlink: Record<string, any> = { ...(opts.base?.downlinkFilters ?? {}) };
    if (form.useTopicBlock !== undefined) {
      const topicBlock = form.useTopicBlock ? splitLines(form.topicBlock ?? '') : [];
      if (topicBlock.length > 0) {
        downlink.topics = { ...clearTopicLists(downlink.topics), block: topicBlock };
      } else {
        const rest = clearTopicLists(downlink.topics);
        if (Object.keys(rest).length > 0) downlink.topics = rest;
        else delete downlink.topics;
      }
    }
    if (form.useGeo !== undefined) {
      const downGeo = parseGeo(form.useGeo, form.geo ?? { minLat: '', maxLat: '', minLng: '', maxLng: '' });
      if (downGeo.error) return { error: downGeo.error };
      if (downGeo.geo) downlink.geo = downGeo.geo;
      else delete downlink.geo;
    }
    if (Object.keys(downlink).length > 0) cfg.downlinkFilters = downlink;
    else delete cfg.downlinkFilters;
  }

  // --- Publish-side (uplink) filters (#3294): channel allow-list (primary)
  // and raw topic filter (advanced). Each sub-field is only managed when the
  // caller supplies it; otherwise the corresponding part of base.uplinkFilters
  // is preserved. The modal supplies neither, so it never touches them. ---
  if (form.uplinkChannels !== undefined || form.uplinkTopicMode !== undefined) {
    const uplink: Record<string, any> = { ...(opts.base?.uplinkFilters ?? {}) };

    if (form.uplinkChannels !== undefined) {
      const channels: Record<string, any> = { ...(uplink.channels ?? {}) };
      delete channels.allow;
      const names = form.uplinkChannels.map((c) => c.trim()).filter(Boolean);
      if (names.length > 0) channels.allow = names;
      if (Object.keys(channels).length > 0) uplink.channels = channels;
      else delete uplink.channels;
    }

    if (form.uplinkTopicMode !== undefined) {
      const topics = clearTopicLists(uplink.topics);
      const list = form.uplinkTopicMode !== 'off' ? splitLines(form.uplinkTopics ?? '') : [];
      if (form.uplinkTopicMode === 'block' && list.length > 0) topics.block = list;
      else if (form.uplinkTopicMode === 'allow' && list.length > 0) topics.allow = list;
      if (Object.keys(topics).length > 0) uplink.topics = topics;
      else delete uplink.topics;
    }

    if (Object.keys(uplink).length > 0) cfg.uplinkFilters = uplink;
    else delete cfg.uplinkFilters;
  }

  // --- Topic rewrites (#3166). Server rejects them on standalone bridges,
  // so clear when there's no parent broker. ---
  if (!cfg.brokerSourceId) {
    if (form.downlinkRewrite !== undefined) delete cfg.downlinkTopicRewrite;
    if (form.uplinkRewrite !== undefined) delete cfg.uplinkTopicRewrite;
  } else {
    applyRewrite(cfg, 'downlinkTopicRewrite', form.downlinkRewrite);
    applyRewrite(cfg, 'uplinkTopicRewrite', form.uplinkRewrite);
  }
  if (form.uplinkRewriteFanOut !== undefined) {
    if (form.uplinkRewriteFanOut) cfg.uplinkRewriteFanOut = true;
    else delete cfg.uplinkRewriteFanOut;
  }

  // --- #6800: lookup-only. Standalone only; the server rejects a parent broker. ---
  if (form.lookupOnly !== undefined) {
    if (form.lookupOnly) {
      if (cfg.brokerSourceId) {
        return {
          error: {
            key: 'mqtt_bridge_config.lookup_only_error_broker',
            fallback: 'A lookup-only bridge must be standalone. Set Parent broker to None.',
          },
        };
      }
      cfg.lookupOnly = true;
      if (form.additionalUpstreams !== undefined) {
        const extras = buildAdditionalUpstreams(form.additionalUpstreams);
        if (extras.error) return { error: extras.error };
        if (extras.list.length > 0) cfg.additionalUpstreams = extras.list;
        else delete cfg.additionalUpstreams;
      }
      const raw = (form.lookupRetentionDays ?? '').trim();
      if (raw === '') {
        delete cfg.lookupRetentionDays;
      } else {
        const days = Number(raw);
        if (!isValidLookupRetentionDays(days)) {
          return {
            error: {
              key: 'mqtt_bridge_config.lookup_only_error_retention',
              fallback: `Retention must be a whole number of days from ${LOOKUP_RETENTION_MIN_DAYS} to ${LOOKUP_RETENTION_MAX_DAYS}`,
            },
          };
        }
        cfg.lookupRetentionDays = days;
      }
    } else {
      delete cfg.lookupOnly;
      delete cfg.lookupRetentionDays;
      // A normal bridge keeps exactly one broker.
      delete cfg.additionalUpstreams;
    }
  }

  return { config: cfg };
}

/**
 * #6800 Phase 2B: the stored `additionalUpstreams` list from the form rows.
 * Blank-URL rows are dropped; a blank password is left out so the server
 * keeps the stored one for that broker.
 */
export function buildAdditionalUpstreams(
  rows: BridgeUpstreamStrings[],
): { list: Array<Record<string, string>>; error?: BridgeConfigError } {
  const list: Array<Record<string, string>> = [];
  for (const row of rows) {
    const url = row.url.trim();
    if (!url) continue;
    const clientId = row.clientId.trim();
    if (clientId && !BRIDGE_CLIENT_ID_PATTERN.test(clientId)) {
      return {
        list: [],
        error: {
          key: 'source.form.error_mqtt_bridge_client_id',
          fallback: 'Client ID must be 8 hex digits, optionally starting with ! (for example !a1b2c3d4)',
        },
      };
    }
    const entry: Record<string, string> = { url };
    if (row.username.trim()) entry.username = row.username.trim();
    if (row.password) entry.password = row.password;
    if (clientId) entry.clientId = clientId;
    list.push(entry);
  }
  if (list.length > MAX_ADDITIONAL_UPSTREAMS) {
    return {
      list: [],
      error: {
        key: 'mqtt_bridge_config.additional_brokers_error_max',
        fallback: `A lookup-only bridge can add at most ${MAX_ADDITIONAL_UPSTREAMS} brokers`,
      },
    };
  }
  return { list };
}

/** #6800 Phase 2B: form rows from a stored `additionalUpstreams` (passwords never hydrated). */
export function upstreamRowsFromConfig(value: unknown): BridgeUpstreamStrings[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((u): u is Record<string, unknown> => !!u && typeof u === 'object' && typeof (u as { url?: unknown }).url === 'string')
    .slice(0, MAX_ADDITIONAL_UPSTREAMS)
    .map((u) => ({
      url: String(u.url),
      username: typeof u.username === 'string' ? u.username : '',
      password: '',
      clientId: typeof u.clientId === 'string' ? u.clientId : '',
    }));
}

/** Hydrate a full bridge form (including page-only fields) from a config blob. */
export function formFromBridgeConfig(config: Record<string, any> | null | undefined): BridgeConfigForm {
  const cfg = config ?? {};

  const downTopicBlock: string[] = cfg.downlinkFilters?.topics?.block ?? [];
  const downGeo = cfg.downlinkFilters?.geo ?? {};
  const hasGeo = GEO_KEYS.some((k) => downGeo[k] != null);

  const upChannels: string[] = Array.isArray(cfg.uplinkFilters?.channels?.allow)
    ? cfg.uplinkFilters.channels.allow
    : [];

  const upTopics = cfg.uplinkFilters?.topics ?? {};
  let uplinkTopicMode: UplinkTopicMode = 'off';
  let uplinkTopics = '';
  if (Array.isArray(upTopics.allow) && upTopics.allow.length > 0) {
    uplinkTopicMode = 'allow';
    uplinkTopics = upTopics.allow.join('\n');
  } else if (Array.isArray(upTopics.block) && upTopics.block.length > 0) {
    uplinkTopicMode = 'block';
    uplinkTopics = upTopics.block.join('\n');
  }

  const savedMode = cfg.mode;
  const savedForwarding = cfg.forwardingMode;

  return {
    brokerId: cfg.brokerSourceId ?? '',
    url: cfg.upstream?.url ?? '',
    username: cfg.upstream?.username ?? '',
    password: '',
    subscriptions: (cfg.subscriptions ?? []).join('\n'),
    mode:
      savedMode === 'publish_only' || savedMode === 'subscribe_only'
        ? savedMode
        : 'bidirectional',
    forwardingMode: savedForwarding === 'single' ? 'single' : 'per_gateway',
    ignoreOkToMqtt: cfg.ignoreOkToMqtt === true,
    dropAutomationUplinks: cfg.dropAutomationUplinks === true,
    skipRaise: cfg.skipRaise === true,
    relayOtherBridges: cfg.relayOtherBridges === true,
    useTopicBlock: downTopicBlock.length > 0,
    topicBlock: downTopicBlock.join('\n'),
    useGeo: hasGeo,
    geo: {
      minLat: downGeo.minLat != null ? String(downGeo.minLat) : '',
      maxLat: downGeo.maxLat != null ? String(downGeo.maxLat) : '',
      minLng: downGeo.minLng != null ? String(downGeo.minLng) : '',
      maxLng: downGeo.maxLng != null ? String(downGeo.maxLng) : '',
    },
    uplinkChannels: upChannels,
    uplinkTopicMode,
    uplinkTopics,
    downlinkRewrite: rewriteRowsFromConfig(cfg.downlinkTopicRewrite),
    uplinkRewrite: rewriteRowsFromConfig(cfg.uplinkTopicRewrite),
    uplinkRewriteFanOut: cfg.uplinkRewriteFanOut === true,
    clientId: typeof cfg.upstream?.clientId === 'string' ? cfg.upstream.clientId : '',
    lookupOnly: cfg.lookupOnly === true,
    lookupRetentionDays: String(resolveLookupRetentionDays(cfg)),
    additionalUpstreams: upstreamRowsFromConfig(cfg.additionalUpstreams),
  };
}

export function emptyBridgeForm(): BridgeConfigForm {
  return {
    brokerId: '',
    url: '',
    username: '',
    password: '',
    subscriptions: 'msh/#',
    mode: 'bidirectional',
    forwardingMode: 'per_gateway',
    ignoreOkToMqtt: false,
    dropAutomationUplinks: false,
    skipRaise: false,
    relayOtherBridges: false,
    useTopicBlock: false,
    topicBlock: '',
    useGeo: false,
    geo: { minLat: '', maxLat: '', minLng: '', maxLng: '' },
    uplinkChannels: [],
    uplinkTopicMode: 'off',
    uplinkTopics: '',
    downlinkRewrite: [],
    uplinkRewrite: [],
    uplinkRewriteFanOut: false,
    clientId: '',
    lookupOnly: false,
    lookupRetentionDays: String(LOOKUP_RETENTION_DEFAULT_DAYS),
    additionalUpstreams: [],
  };
}
