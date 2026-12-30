/**
 * MeshCore Analyzer Observer (#4457 Phase 3, extended #5014 Phase 2) — pure
 * form <-> config mapping for the Observer broker editor.
 *
 * The editor lived in the Dashboard source modal until #5831 moved it to the
 * MeshCore Configuration page (MeshCoreObserverBrokerEditor +
 * hooks/useObserverConfigDraft). The modal now only carries the stored block
 * through a save (`observerConfigForSourceSave`). Every branch here is worth
 * a unit test, hence the separate module.
 *
 * The client-side checks here MIRROR the server's validateObserverConfig
 * (src/server/routes/sourceRoutes.ts, spec'd in
 * MESHMAPPER_OBSERVER_PHASE2_SPEC.md §3.4). They exist to give fast, specific
 * feedback — the server remains the authority and re-checks everything.
 *
 * #5014 Phase 2 replaced the single-broker `brokerUrl` / block-level
 * `tokenAudience` shape with a `brokers[]` list. The legacy shape is still
 * read (see `observerFormFromConfig`, mirroring `normalizeObserverBrokers` in
 * src/server/meshcoreConfig.ts), but never written — the first save from the
 * Configuration page's broker editor migrates it to `brokers[0]`.
 *
 * #6454 added optional owner claims (`ownerPublicKey` / `ownerEmail`): a
 * source-level default plus a per-broker override, token-mode brokers only.
 * Their rules live in src/utils/observerOwnerClaims.ts, shared with the server.
 */
import { isValidOwnerEmailInput, isValidOwnerPublicKeyInput } from '../../utils/observerOwnerClaims';

/**
 * How MeshMonitor authenticates to a broker (#4595).
 * - `token`: Ed25519-signed token, username `v1_{PUBLIC_KEY}`.
 * - `password`: static MQTT username/password. The password is NOT part of
 *   this form — it is stored through PUT /api/sources/:id/observer/credentials
 *   so it never rides along in `sources.config`.
 */
export type ObserverAuthMode = 'token' | 'password';

/**
 * One editable broker row. `id` is a client-only React key + row identity;
 * it is NEVER persisted and is NOT the server's brokerKey (that is derived
 * server-side, and by `observerBrokerFormKey` below for client-only dupe
 * detection).
 */
export interface ObserverBrokerForm {
  id: string;
  url: string;
  authMode: ObserverAuthMode;
  tokenAudience: string;
  /** Per-broker token lifetime in seconds (300..86400). '' = the 24 h default. Token mode only. */
  tokenTtlSeconds: string;
  label: string;
  /**
   * Verify the broker's TLS certificate (#6250). Default true. Off lets a
   * self-signed TLS broker connect, at the cost of man-in-the-middle safety.
   */
  verifyTls: boolean;
  /** Per-broker owner key override (#6454). Blank = inherit the source default. */
  ownerPublicKey: string;
  /** Per-broker owner email override (#6454). Blank = inherit the source default. */
  ownerEmail: string;
}

/**
 * Modal form state — all strings, because inputs are all strings.
 * `brokerUrl` / `tokenAudience` / a block-level `authMode` input are GONE —
 * every broker property now lives on its row (#5014 Phase 2).
 */
export interface ObserverForm {
  enabled: boolean;
  iataCode: string;
  brokers: ObserverBrokerForm[];
  /** Source-level default `owner` claim (#6454). Blank = no claim. */
  ownerPublicKey: string;
  /** Source-level default `email` claim (#6454). Blank = no claim. */
  ownerEmail: string;
}

/** One broker as persisted inside `sources.config.observer.brokers[]`. */
export interface ObserverBrokerWire {
  url: string;
  authMode: ObserverAuthMode;
  /** Omitted entirely in password mode. */
  tokenAudience?: string;
  /**
   * Per-broker token lifetime in seconds (300..86400). Token mode only, and
   * omitted when blank, which means the 24 h default.
   */
  tokenTtlSeconds?: number;
  /** Omitted entirely when blank. */
  label?: string;
  /**
   * Present (and false) only when the operator turned TLS certificate checks
   * off for this broker (#6250). Omitted means "verify", the default.
   */
  rejectUnauthorized?: false;
  /** Token mode only, omitted when blank (#6454). */
  ownerPublicKey?: string;
  /** Token mode only, omitted when blank (#6454). */
  ownerEmail?: string;
}

/**
 * The observer block as persisted. NOTE: no `brokerUrl`, no top-level
 * `tokenAudience` — writing this object is what clears the legacy fields.
 * Block-level `authMode` survives only as a mirror of `brokers[0].authMode`,
 * matching what `observerConfigFromSource` reports as the flat mirror.
 */
export interface ObserverConfigWire {
  enabled: boolean;
  authMode: ObserverAuthMode;
  iataCode: string;
  brokers: ObserverBrokerWire[];
  /** Omitted when blank (#6454). */
  ownerPublicKey?: string;
  /** Omitted when blank (#6454). */
  ownerEmail?: string;
}

export function emptyObserverForm(): ObserverForm {
  return { enabled: false, iataCode: '', brokers: [], ownerPublicKey: '', ownerEmail: '' };
}

/**
 * MUST match MAX_OBSERVER_BROKERS in src/server/routes/sourceRoutes.ts.
 * Duplicated rather than imported — pages must not pull from src/server
 * (same rule as MAX_HOP_LIMIT in DashboardPage.tsx).
 */
export const MAX_OBSERVER_BROKERS = 8;

// Row `id` generation. crypto.randomUUID() is available in every modern
// browser and in jsdom (Vitest), but the fallback keeps this module free of
// an environment assumption.
let rowIdCounter = 0;
function newRowId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  rowIdCounter += 1;
  return `obs-broker-${rowIdCounter}`;
}

/**
 * Client mirror of the server's observerBrokerKey():
 * normalizeBrokerUrl(url).toLowerCase(). Used ONLY for client-side duplicate
 * detection — never sent to the server, which re-derives it.
 *
 * Mirrors normalizeBrokerUrl in src/server/transports/mqttBrokerClient.ts:
 * trim; pass an explicit mqtt/mqtts/ws/wss/tcp/tls scheme through unchanged;
 * otherwise, if the text after the last `:` parses as 8883 or 8884, prefix
 * `mqtts://`; otherwise prefix `mqtt://`. Then lowercase the whole thing.
 */
export function observerBrokerFormKey(url: string): string {
  const trimmed = url.trim();
  let normalized: string;
  if (/^(mqtt|mqtts|ws|wss|tcp|tls):\/\//i.test(trimmed)) {
    normalized = trimmed;
  } else {
    const colonIdx = trimmed.lastIndexOf(':');
    let scheme = 'mqtt://';
    if (colonIdx > 0) {
      const port = Number(trimmed.slice(colonIdx + 1));
      if (port === 8883 || port === 8884) scheme = 'mqtts://';
    }
    normalized = scheme + trimmed;
  }
  return normalized.toLowerCase();
}

/**
 * A one-click starting point for a broker row (#5014 Phase 2).
 *
 * This table and OBSERVER_REGIONAL_BROKER_PRESETS below are the only places
 * a built-in preset is defined, and the server keeps no list of them (a preset
 * row is saved, validated and published exactly as a hand-typed row with the
 * same values). Brokers an admin saves live server-side instead
 * (/api/meshcore-observer-broker-presets) and join the same picker.
 * Adding an analyzer is one entry here, one `labelKey` string in public/locales/en.json, and a row in the presets
 * table of docs/features/meshcore-analyzer-observer.md.
 */
export interface ObserverBrokerPreset {
  /** React key + stable handle for tests. `'custom'` is the blank row. */
  id: string;
  labelKey: string;
  labelFallback: string;
  /** Blank for 'custom'. */
  url: string;
  tokenAudience: string;
  /** Persisted `label`. Blank for 'custom'. */
  label: string;
}

/**
 * Every named preset is token-mode, WSS on 443, host-as-audience, and
 * publishes the LetsMesh-style `meshcore/{IATA}/{PUBLIC_KEY}/{packets|status}`
 * topics — the publisher has no per-host behaviour, so that is the bar a new
 * entry must clear.
 *
 * Sources:
 * - MeshMapper / LetsMesh: the upstream reference implementation
 *   (agessaman/meshcore-packet-capture, presets/meshmapper.toml and
 *   presets/letsmesh.toml — see MESHMAPPER_OBSERVER_PHASE2_SPEC.md §1.7).
 * - meshcore.ca (#5671): https://meshcore.ca/analyzer/broker-reference/ and
 *   the machine-readable https://meshcore.ca/analyzer/observer-config.json
 *   (version 2026.09), read 2026-10-08.
 * - RF Lab (#5672): https://rflab.io/guides/observer-firmware.html ("RF Lab
 *   broker" card, pyMC block and Home Assistant table all agree), read
 *   2026-10-08.
 *
 * `custom` stays last: it is the escape hatch, not an analyzer.
 */
export const OBSERVER_BROKER_PRESETS: readonly ObserverBrokerPreset[] = [
  {
    id: 'meshmapper',
    labelKey: 'meshcore.form.observer_preset_meshmapper',
    labelFallback: 'MeshMapper',
    url: 'wss://mqtt.meshmapper.net:443',
    tokenAudience: 'mqtt.meshmapper.net',
    label: 'MeshMapper',
  },
  {
    id: 'letsmesh_us',
    labelKey: 'meshcore.form.observer_preset_letsmesh_us',
    labelFallback: 'LetsMesh US',
    url: 'wss://mqtt-us-v1.letsmesh.net:443',
    tokenAudience: 'mqtt-us-v1.letsmesh.net',
    label: 'LetsMesh US',
  },
  {
    id: 'letsmesh_eu',
    labelKey: 'meshcore.form.observer_preset_letsmesh_eu',
    labelFallback: 'LetsMesh EU',
    url: 'wss://mqtt-eu-v1.letsmesh.net:443',
    tokenAudience: 'mqtt-eu-v1.letsmesh.net',
    label: 'LetsMesh EU',
  },
  {
    id: 'meshcore_ca_primary',
    labelKey: 'meshcore.form.observer_preset_meshcore_ca_primary',
    labelFallback: 'meshcore.ca Primary',
    url: 'wss://mqtt1.meshcore.ca:443',
    tokenAudience: 'mqtt1.meshcore.ca',
    label: 'meshcore.ca Primary',
  },
  {
    id: 'meshcore_ca_backup',
    labelKey: 'meshcore.form.observer_preset_meshcore_ca_backup',
    labelFallback: 'meshcore.ca Backup',
    url: 'wss://mqtt2.meshcore.ca:443',
    tokenAudience: 'mqtt2.meshcore.ca',
    label: 'meshcore.ca Backup',
  },
  {
    id: 'rflab',
    labelKey: 'meshcore.form.observer_preset_rflab',
    labelFallback: 'RF Lab',
    url: 'wss://mqtt.rflab.io:443',
    tokenAudience: 'mqtt.rflab.io',
    label: 'RF Lab',
  },
  {
    id: 'custom',
    labelKey: 'meshcore.form.observer_preset_custom',
    labelFallback: 'Custom…',
    url: '',
    tokenAudience: '',
    label: '',
  },
];

/**
 * Regional analyzers: more brokers that clear the same bar as the presets above
 * (token mode, WSS on 443, host-as-audience, the publisher's default topics).
 * Offered after the featured presets in the "Add a broker" picker.
 *
 * Source: agessaman/meshcore-packet-capture (MIT), the reference observer
 * client, `presets/*.toml`, read 2026-12-29. Only its `method = "token"`,
 * `transport = "websockets"`, port 443 entries with `audience` equal to the
 * server are listed, with its `websocket_path` where it sets one (Meshomatic
 * answers only there); username/password and anonymous brokers are left to the
 * Custom row or a saved broker, because their logins are per operator.
 */
export const OBSERVER_REGIONAL_BROKER_PRESETS: readonly ObserverBrokerPreset[] = [
  {
    id: 'atvirastinklas',
    labelKey: 'meshcore.form.observer_preset_atvirastinklas',
    labelFallback: 'Atviras Tinklas',
    url: 'wss://mqtt-mc.atvirastinklas.lt:443',
    tokenAudience: 'mqtt-mc.atvirastinklas.lt',
    label: 'Atviras Tinklas',
  },
  {
    id: 'bostonmesh',
    labelKey: 'meshcore.form.observer_preset_bostonmesh',
    labelFallback: 'Boston Mesh',
    url: 'wss://mqttmc01.bostonme.sh:443',
    tokenAudience: 'mqttmc01.bostonme.sh',
    label: 'Boston Mesh',
  },
  {
    id: 'cascadiamesh',
    labelKey: 'meshcore.form.observer_preset_cascadiamesh',
    labelFallback: 'Cascadia Mesh',
    url: 'wss://mqtt-v1.cascadiamesh.org:443',
    tokenAudience: 'mqtt-v1.cascadiamesh.org',
    label: 'Cascadia Mesh',
  },
  {
    id: 'chimesh',
    labelKey: 'meshcore.form.observer_preset_chimesh',
    labelFallback: 'ChiMesh',
    url: 'wss://mqtt.chimesh.org:443',
    tokenAudience: 'mqtt.chimesh.org',
    label: 'ChiMesh',
  },
  {
    id: 'coloradomesh',
    labelKey: 'meshcore.form.observer_preset_coloradomesh',
    labelFallback: 'Colorado Mesh',
    url: 'wss://mqtt.meshcore.coloradomesh.org:443',
    tokenAudience: 'mqtt.meshcore.coloradomesh.org',
    label: 'Colorado Mesh',
  },
  {
    id: 'comchan',
    labelKey: 'meshcore.form.observer_preset_comchan',
    labelFallback: 'ComChan',
    url: 'wss://obs.comchan.net:443',
    tokenAudience: 'obs.comchan.net',
    label: 'ComChan',
  },
  {
    id: 'corecomms',
    labelKey: 'meshcore.form.observer_preset_corecomms',
    labelFallback: 'CoreComms',
    url: 'wss://mqtt.corecomms.net:443/mqtt',
    tokenAudience: 'mqtt.corecomms.net',
    label: 'CoreComms',
  },
  {
    id: 'czechmesh_1',
    labelKey: 'meshcore.form.observer_preset_czechmesh_1',
    labelFallback: 'Czech Mesh 1',
    url: 'wss://mqtt1.meshcore.cz:443',
    tokenAudience: 'mqtt1.meshcore.cz',
    label: 'Czech Mesh 1',
  },
  {
    id: 'czechmesh_2',
    labelKey: 'meshcore.form.observer_preset_czechmesh_2',
    labelFallback: 'Czech Mesh 2',
    url: 'wss://mqtt2.meshcore.website:443',
    tokenAudience: 'mqtt2.meshcore.website',
    label: 'Czech Mesh 2',
  },
  {
    id: 'dutchmeshcore_1',
    labelKey: 'meshcore.form.observer_preset_dutchmeshcore_1',
    labelFallback: 'Dutch MeshCore 1',
    url: 'wss://collector1.dutchmeshcore.nl:443',
    tokenAudience: 'collector1.dutchmeshcore.nl',
    label: 'Dutch MeshCore 1',
  },
  {
    id: 'dutchmeshcore_2',
    labelKey: 'meshcore.form.observer_preset_dutchmeshcore_2',
    labelFallback: 'Dutch MeshCore 2',
    url: 'wss://collector2.dutchmeshcore.nl:443',
    tokenAudience: 'collector2.dutchmeshcore.nl',
    label: 'Dutch MeshCore 2',
  },
  {
    id: 'flmesh_us',
    labelKey: 'meshcore.form.observer_preset_flmesh_us',
    labelFallback: 'FL Mesh',
    url: 'wss://mcmqtt.jntconnections.com:443',
    tokenAudience: 'mcmqtt.jntconnections.com',
    label: 'FL Mesh',
  },
  {
    id: 'gomesh',
    labelKey: 'meshcore.form.observer_preset_gomesh',
    labelFallback: 'GoMesh',
    url: 'wss://mqtt.gomesh.dev:443',
    tokenAudience: 'mqtt.gomesh.dev',
    label: 'GoMesh',
  },
  {
    id: 'idahomesh',
    labelKey: 'meshcore.form.observer_preset_idahomesh',
    labelFallback: 'Idaho Mesh',
    url: 'wss://mqtt.idahomesh.org:443/mqtt',
    tokenAudience: 'mqtt.idahomesh.org',
    label: 'Idaho Mesh',
  },
  {
    id: 'ipnt_uk',
    labelKey: 'meshcore.form.observer_preset_ipnt_uk',
    labelFallback: 'IPNT UK',
    url: 'wss://mqtt.ipnt.uk:443',
    tokenAudience: 'mqtt.ipnt.uk',
    label: 'IPNT UK',
  },
  {
    id: 'meshat_se',
    labelKey: 'meshcore.form.observer_preset_meshat_se',
    labelFallback: 'Meshat.se',
    url: 'wss://meshcore-mqtt.meshat.se:443',
    tokenAudience: 'meshcore-mqtt.meshat.se',
    label: 'Meshat.se',
  },
  {
    id: 'meshcore_fi',
    labelKey: 'meshcore.form.observer_preset_meshcore_fi',
    labelFallback: 'MeshCore Finland',
    url: 'wss://mc-mqtt.meshcore.fi:443',
    tokenAudience: 'mc-mqtt.meshcore.fi',
    label: 'MeshCore Finland',
  },
  {
    id: 'meshloom',
    labelKey: 'meshcore.form.observer_preset_meshloom',
    labelFallback: 'Meshloom',
    url: 'wss://mqtt.meshloom.app:443',
    tokenAudience: 'mqtt.meshloom.app',
    label: 'Meshloom',
  },
  {
    id: 'meshomatic',
    labelKey: 'meshcore.form.observer_preset_meshomatic',
    labelFallback: 'Meshomatic US East',
    url: 'wss://us-east.meshomatic.net:443/mqtt',
    tokenAudience: 'us-east.meshomatic.net',
    label: 'Meshomatic US East',
  },
  {
    id: 'meshtexas',
    labelKey: 'meshcore.form.observer_preset_meshtexas',
    labelFallback: 'Mesh Texas',
    url: 'wss://mqtt.meshtexas.org:443/mqtt',
    tokenAudience: 'mqtt.meshtexas.org',
    label: 'Mesh Texas',
  },
  {
    id: 'nz_analyzer',
    labelKey: 'meshcore.form.observer_preset_nz_analyzer',
    labelFallback: 'NZ Analyzer',
    url: 'wss://meshcore-mqtt-1.baird.io:443',
    tokenAudience: 'meshcore-mqtt-1.baird.io',
    label: 'NZ Analyzer',
  },
  {
    id: 'sacmesh',
    labelKey: 'meshcore.form.observer_preset_sacmesh',
    labelFallback: 'SacMesh',
    url: 'wss://mqtt.sacmesh.org:443',
    tokenAudience: 'mqtt.sacmesh.org',
    label: 'SacMesh',
  },
  {
    id: 'upstatemesh',
    labelKey: 'meshcore.form.observer_preset_upstatemesh',
    labelFallback: 'Upstate Mesh',
    url: 'wss://mqtt.upst8me.sh:443/mqtt',
    tokenAudience: 'mqtt.upst8me.sh',
    label: 'Upstate Mesh',
  },
  {
    id: 'waev',
    labelKey: 'meshcore.form.observer_preset_waev',
    labelFallback: 'WAEV',
    url: 'wss://mqtt.waev.app:443',
    tokenAudience: 'mqtt.waev.app',
    label: 'WAEV',
  },
  {
    id: 'wcmesh',
    labelKey: 'meshcore.form.observer_preset_wcmesh',
    labelFallback: 'WC Mesh',
    url: 'wss://mqtt.wcmesh.com:443',
    tokenAudience: 'mqtt.wcmesh.com',
    label: 'WC Mesh',
  },
];

/** Every built-in preset: featured (with Custom) then regional. */
export const ALL_OBSERVER_BROKER_PRESETS: readonly ObserverBrokerPreset[] = [
  ...OBSERVER_BROKER_PRESETS,
  ...OBSERVER_REGIONAL_BROKER_PRESETS,
];

/** A built-in preset by id, or undefined. */
export function findObserverBrokerPreset(id: string): ObserverBrokerPreset | undefined {
  return ALL_OBSERVER_BROKER_PRESETS.find((p) => p.id === id);
}

/**
 * Saved brokers (an admin-curated list, /api/meshcore-observer-broker-presets)
 * share the picker with the built-in presets. Their picker id is this prefix
 * plus the row id, so it can never collide with a built-in id.
 */
export const SAVED_OBSERVER_PRESET_PREFIX = 'saved:';

export function savedObserverPresetId(id: number): string {
  return `${SAVED_OBSERVER_PRESET_PREFIX}${id}`;
}

/** The saved-broker row id in a picker id, or null for a built-in id. */
export function parseSavedObserverPresetId(pickId: string): number | null {
  if (!pickId.startsWith(SAVED_OBSERVER_PRESET_PREFIX)) return null;
  const id = Number(pickId.slice(SAVED_OBSERVER_PRESET_PREFIX.length));
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** What a saved broker carries (no secrets). */
export interface SavedObserverBrokerValues {
  name: string;
  url: string;
  authMode: ObserverAuthMode;
  tokenAudience: string | null;
  verifyTls: boolean;
}

/** Fresh row from a saved broker, with a generated `id`. */
export function observerBrokerFormFromSaved(saved: SavedObserverBrokerValues): ObserverBrokerForm {
  return {
    ...emptyObserverBrokerForm(),
    url: saved.url,
    authMode: saved.authMode === 'password' ? 'password' : 'token',
    tokenAudience: saved.authMode === 'password' ? '' : (saved.tokenAudience ?? ''),
    label: saved.name.slice(0, 64),
    verifyTls: saved.verifyTls !== false,
  };
}

/**
 * The saved-broker body for a broker row, named by its label or else its host.
 * Only the reusable fields travel: owner claims, token lifetime and any login
 * stay with the source.
 */
export function savedObserverBrokerFromForm(row: ObserverBrokerForm): SavedObserverBrokerValues {
  const url = row.url.trim();
  let host = url;
  try {
    host = new URL(observerBrokerFormKey(url)).hostname || url;
  } catch {
    /* keep the raw text; the server rejects an invalid URL */
  }
  return {
    name: (row.label.trim() || host).slice(0, 64),
    url,
    authMode: row.authMode,
    tokenAudience: row.authMode === 'token' ? row.tokenAudience.trim() : null,
    verifyTls: row.verifyTls,
  };
}

/** Fresh row from a preset, with a generated `id`. */
export function observerBrokerFormFromPreset(preset: ObserverBrokerPreset): ObserverBrokerForm {
  return {
    id: newRowId(),
    url: preset.url,
    authMode: 'token',
    tokenAudience: preset.tokenAudience,
    tokenTtlSeconds: '',
    label: preset.label,
    verifyTls: true,
    ownerPublicKey: '',
    ownerEmail: '',
  };
}

/** Blank token-mode row with a generated `id`. */
export function emptyObserverBrokerForm(): ObserverBrokerForm {
  return {
    id: newRowId(),
    url: '',
    authMode: 'token',
    tokenAudience: '',
    tokenTtlSeconds: '',
    label: '',
    verifyTls: true,
    ownerPublicKey: '',
    ownerEmail: '',
  };
}

/**
 * Seed the form from a source's stored config. Tolerates a missing block, a
 * non-object block, and missing individual fields.
 *
 * This is where legacy (pre-#5014) configs get lifted into `brokers[0]`, and
 * it mirrors `normalizeObserverBrokers`'s precedence exactly
 * (src/server/meshcoreConfig.ts):
 *  1. A non-empty `brokers` array WINS OUTRIGHT — `brokerUrl` on the same
 *     block is not unioned in.
 *  2. A `brokers[]` entry with no `authMode` falls back to the block-level
 *     `authMode`; a `brokers[]` entry with no `tokenAudience` gets `''` —
 *     NEVER the block-level `tokenAudience` (that inheritance applies only to
 *     the synthesized legacy entry below).
 *  3. Otherwise, a non-empty legacy `brokerUrl` synthesizes exactly one row,
 *     inheriting the block-level `authMode` and `tokenAudience`.
 *
 * Migration is realised on save, not on load (see `buildObserverConfig`): a
 * user who opens and cancels the modal changes nothing on disk.
 */
export function observerFormFromConfig(config: unknown): ObserverForm {
  if (typeof config !== 'object' || config === null || Array.isArray(config)) {
    return emptyObserverForm();
  }
  const c = config as Record<string, unknown>;
  const blockAuthMode: ObserverAuthMode = c.authMode === 'password' ? 'password' : 'token';

  let brokers: ObserverBrokerForm[];
  const brokersRaw = c.brokers;
  if (Array.isArray(brokersRaw) && brokersRaw.length > 0) {
    brokers = brokersRaw.map((entryRaw) => {
      const entry: Record<string, unknown> =
        typeof entryRaw === 'object' && entryRaw !== null && !Array.isArray(entryRaw)
          ? (entryRaw as Record<string, unknown>)
          : {};
      const authMode: ObserverAuthMode =
        entry.authMode === 'password' ? 'password' : entry.authMode === 'token' ? 'token' : blockAuthMode;
      return {
        id: newRowId(),
        url: typeof entry.url === 'string' ? entry.url : '',
        authMode,
        // NEVER inherit the block-level tokenAudience here — see rule 2 above.
        tokenAudience: typeof entry.tokenAudience === 'string' ? entry.tokenAudience : '',
        tokenTtlSeconds: typeof entry.tokenTtlSeconds === 'number' ? String(entry.tokenTtlSeconds) : '',
        label: typeof entry.label === 'string' ? entry.label : '',
        verifyTls: entry.rejectUnauthorized !== false,
        ownerPublicKey: typeof entry.ownerPublicKey === 'string' ? entry.ownerPublicKey : '',
        ownerEmail: typeof entry.ownerEmail === 'string' ? entry.ownerEmail : '',
      };
    });
  } else if (typeof c.brokerUrl === 'string' && c.brokerUrl.trim() !== '') {
    // Legacy -> brokers[0]. This is the ONE case that inherits the
    // block-level tokenAudience.
    brokers = [
      {
        id: newRowId(),
        url: c.brokerUrl,
        authMode: blockAuthMode,
        tokenAudience: typeof c.tokenAudience === 'string' ? c.tokenAudience : '',
        tokenTtlSeconds: '',
        label: '',
        verifyTls: true,
        ownerPublicKey: '',
        ownerEmail: '',
      },
    ];
  } else {
    brokers = [];
  }

  return {
    enabled: c.enabled === true,
    iataCode: typeof c.iataCode === 'string' ? c.iataCode : '',
    brokers,
    ownerPublicKey: typeof c.ownerPublicKey === 'string' ? c.ownerPublicKey : '',
    ownerEmail: typeof c.ownerEmail === 'string' ? c.ownerEmail : '',
  };
}

const ALLOWED_SCHEMES = new Set(['ws', 'wss', 'mqtt', 'mqtts']);

/** Owner fields may be absent on a form built before #6454; treat that as blank. */
function trimmed(v: string | undefined): string {
  return (v ?? '').trim();
}

function toWire(row: ObserverBrokerForm): ObserverBrokerWire {
  const isToken = row.authMode === 'token';
  return {
    url: row.url.trim(),
    authMode: row.authMode,
    // Password-mode rows drop tokenAudience entirely rather than carrying a
    // stale value — the existing #4595 rule, now per row.
    ...(isToken ? { tokenAudience: row.tokenAudience.trim() } : {}),
    // Token lifetime rides only in a token; the server validates the bounds.
    ...(isToken && trimmed(row.tokenTtlSeconds) ? { tokenTtlSeconds: Number(trimmed(row.tokenTtlSeconds)) } : {}),
    ...(row.label.trim() ? { label: row.label.trim() } : {}),
    ...(row.verifyTls === false ? { rejectUnauthorized: false as const } : {}),
    // Owner claims ride only in a token, so a password row drops them (#6454).
    ...(isToken && trimmed(row.ownerPublicKey) ? { ownerPublicKey: trimmed(row.ownerPublicKey) } : {}),
    ...(isToken && trimmed(row.ownerEmail) ? { ownerEmail: trimmed(row.ownerEmail) } : {}),
  };
}

/** The block-level owner claims, omitted when blank (#6454). */
function ownerWire(form: ObserverForm): Pick<ObserverConfigWire, 'ownerPublicKey' | 'ownerEmail'> {
  return {
    ...(trimmed(form.ownerPublicKey) ? { ownerPublicKey: trimmed(form.ownerPublicKey) } : {}),
    ...(trimmed(form.ownerEmail) ? { ownerEmail: trimmed(form.ownerEmail) } : {}),
  };
}

type ObserverBuildError = { key: string; fallback: string; params?: Record<string, string | number> };

/**
 * Owner-claim checks (#6454): the source default, then each token row's
 * override. Run whether or not the observer is enabled, so a bad value is
 * never stored. Same rules as the server (src/utils/observerOwnerClaims.ts).
 */
function ownerClaimError(form: ObserverForm, rows: ObserverBrokerForm[]): ObserverBuildError | null {
  if (!isValidOwnerPublicKeyInput(form.ownerPublicKey)) {
    return { key: 'meshcore.observer.owner_key_invalid', fallback: OWNER_KEY_INVALID_FALLBACK };
  }
  if (!isValidOwnerEmailInput(form.ownerEmail)) {
    return { key: 'meshcore.observer.owner_email_invalid', fallback: OWNER_EMAIL_INVALID_FALLBACK };
  }
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.authMode !== 'token') continue;
    const index = i + 1;
    if (!isValidOwnerPublicKeyInput(row.ownerPublicKey)) {
      return {
        key: 'meshcore.observer.broker_owner_key_invalid',
        fallback: 'Broker {{index}}: owner public key must be 64 hex characters',
        params: { index },
      };
    }
    if (!isValidOwnerEmailInput(row.ownerEmail)) {
      return {
        key: 'meshcore.observer.broker_owner_email_invalid',
        fallback: 'Broker {{index}}: owner email is not a valid address',
        params: { index },
      };
    }
  }
  return null;
}

/** Inline messages, shared by the editor and the save-time check. */
export const OWNER_KEY_INVALID_FALLBACK = 'Owner public key must be 64 hex characters';
export const OWNER_EMAIL_INVALID_FALLBACK = 'Owner email is not a valid address';

/**
 * Validate + build. Returns `{ config }` on success, or
 * `{ error: { key, fallback, params? } }` for the first failing check.
 *
 * `key`/`fallback` are i18n inputs, NOT rendered text — the caller does
 * `t(key, fallback, params)` (the three-arg `t()` overload). Fallbacks use
 * `{{index}}` / `{{max}}` placeholders that `params` fills in.
 */
export function buildObserverConfig(form: ObserverForm): {
  config?: ObserverConfigWire;
  error?: ObserverBuildError;
} {
  // Row sanitisation, run first regardless of enabled/disabled: drop rows
  // whose url/label/tokenAudience/tokenTtlSeconds/ownerPublicKey/ownerEmail
  // are ALL blank (an untouched blank row the user added and abandoned). A
  // row with a blank URL but other content is kept, so it fails the
  // URL-required check loudly instead of vanishing.
  const rows = form.brokers.filter((row) => {
    const allBlank =
      row.url.trim() === '' &&
      row.label.trim() === '' &&
      row.tokenAudience.trim() === '' &&
      trimmed(row.tokenTtlSeconds) === '' &&
      trimmed(row.ownerPublicKey) === '' &&
      trimmed(row.ownerEmail) === '';
    return !allBlank;
  });

  // Too-many-brokers is checked BEFORE the disabled short-circuit, so a
  // disabled block cannot smuggle more than MAX_OBSERVER_BROKERS rows past
  // client-side validation (the server enforces this regardless of
  // `enabled`, via TOO_MANY_BROKERS / OBSERVER_CONFIG_TOO_LARGE).
  if (rows.length > MAX_OBSERVER_BROKERS) {
    return {
      error: {
        key: 'meshcore.form.observer_error_too_many_brokers',
        fallback: 'At most {{max}} brokers are allowed',
        params: { max: MAX_OBSERVER_BROKERS },
      },
    };
  }

  const ownerError = ownerClaimError(form, rows);
  if (ownerError) return { error: ownerError };

  // Disabled — no further validation. Preserve the operator's work (rows +
  // iataCode) so a disable -> re-enable round-trip does not wipe the broker
  // list. Safe because the server's `enabled !== true` early return precedes
  // every URL/audience/MISSING_BROKER check.
  if (!form.enabled) {
    return {
      config: {
        enabled: false,
        authMode: rows[0]?.authMode ?? 'token',
        iataCode: form.iataCode.trim().toUpperCase(),
        brokers: rows.map(toWire),
        ...ownerWire(form),
      },
    };
  }

  if (rows.length === 0) {
    return {
      error: {
        key: 'meshcore.form.observer_error_no_brokers',
        fallback: 'Add at least one broker',
      },
    };
  }

  // Per-row checks, in row order, 1-based index in the reported error —
  // first failure wins. Duplicate detection is folded into the same pass:
  // each row's normalized key is checked against every prior row's key
  // before being recorded.
  const seenKeys = new Map<string, number>();
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const index = i + 1;
    const rawUrl = row.url.trim();

    if (!rawUrl) {
      return {
        error: {
          key: 'meshcore.form.observer_error_broker_required',
          fallback: 'Broker {{index}}: broker URL is required',
          params: { index },
        },
      };
    }

    // A bare host:port has no scheme and passes through — the server
    // normalizes it to mqtt://. Do not "fix" this (Phase 1 deviation,
    // carried into Phase 2).
    const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(rawUrl);
    if (schemeMatch && !ALLOWED_SCHEMES.has(schemeMatch[1].toLowerCase())) {
      return {
        error: {
          key: 'meshcore.form.observer_error_broker_scheme',
          fallback: 'Broker {{index}}: URL must use ws://, wss://, mqtt:// or mqtts:// (or a bare host:port)',
          params: { index },
        },
      };
    }

    let hostname = '';
    try {
      hostname = new URL(schemeMatch ? rawUrl : `mqtt://${rawUrl}`).hostname;
    } catch {
      // hostname stays '' — handled below.
    }
    if (!hostname) {
      return {
        error: {
          key: 'meshcore.form.observer_error_broker_invalid',
          fallback: 'Broker {{index}}: URL is not a valid address',
          params: { index },
        },
      };
    }

    // Token audience — non-empty, <=255 chars, no whitespace. Skipped
    // entirely in password mode (#4595): a static-credential broker verifies
    // no signature, so it has no audience to match.
    if (row.authMode === 'token') {
      const rawAudience = row.tokenAudience.trim();
      if (!rawAudience || rawAudience.length > 255 || /\s/.test(rawAudience)) {
        return {
          error: {
            key: 'meshcore.form.observer_error_broker_audience',
            fallback: 'Broker {{index}}: token audience must be non-empty and contain no spaces',
            params: { index },
          },
        };
      }
    }

    if (row.label.trim().length > 64) {
      return {
        error: {
          key: 'meshcore.form.observer_error_broker_label',
          fallback: 'Broker {{index}}: label must be at most 64 characters',
          params: { index },
        },
      };
    }

    const key = observerBrokerFormKey(row.url);
    if (seenKeys.has(key)) {
      return {
        error: {
          key: 'meshcore.form.observer_error_duplicate_broker',
          fallback: "Broker {{index}} duplicates another broker's URL",
          params: { index },
        },
      };
    }
    seenKeys.set(key, i);
  }

  // IATA code — 3 letters, or the literal 'test' (case-insensitive). Shared
  // across every broker (it is the region segment of the topic, not a
  // per-broker property), so this check runs once, block-level, last.
  const rawIata = form.iataCode.trim();
  const isThreeLetters = /^[A-Za-z]{3}$/.test(rawIata);
  const isTest = rawIata.toLowerCase() === 'test';
  if (!isThreeLetters && !isTest) {
    return {
      error: {
        key: 'meshcore.form.observer_error_iata',
        fallback: "Region must be a 3-letter IATA code (e.g. MCO) or 'test'",
      },
    };
  }

  return {
    config: {
      enabled: true,
      // Block-level mirror of brokers[0], matching observerConfigFromSource.
      authMode: rows[0].authMode,
      iataCode: rawIata.toUpperCase(),
      brokers: rows.map(toWire),
      ...ownerWire(form),
    },
  };
}

const ERROR_CODE_KEY_MAP: Record<string, string> = {
  INVALID_BROKER_URL: 'meshcore.form.observer_error_broker_invalid',
  INVALID_IATA_CODE: 'meshcore.form.observer_error_iata',
  OBSERVER_REQUIRES_COMPANION: 'meshcore.form.observer_error_requires_companion',
  OBSERVER_KEY_IN_CONFIG: 'meshcore.form.observer_error_key_in_config',
  INVALID_OBSERVER_AUTH_MODE: 'meshcore.form.observer_error_auth_mode',
};

/**
 * Map a server error `code` from a failed source save onto an i18n key, or
 * null when the code is not observer-related (caller then falls back to the
 * server's own `error` string, as today).
 */
export function observerErrorMessageKey(code: string | undefined | null): string | null {
  if (!code) return null;
  return ERROR_CODE_KEY_MAP[code] ?? null;
}

/**
 * The observer block the Dashboard source form sends back on save (#5831).
 *
 * The form no longer edits the Observer, but the source PUT stores the config
 * it is sent, so a save that left `observer` out would drop it. This returns
 * the stored block unchanged, minus the read-only `brokerCount` the source
 * list adds, or undefined when the source has none. A repeater cannot run the
 * Observer (the server refuses an enabled block there), so switching the
 * device type to repeater turns it off rather than failing the save.
 */
export function observerConfigForSourceSave(
  stored: unknown,
  isRepeater: boolean,
): Record<string, unknown> | undefined {
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return undefined;
  const { brokerCount: _brokerCount, ...block } = stored as Record<string, unknown>;
  return isRepeater && block.enabled === true ? { ...block, enabled: false } : block;
}

// ---------------------------------------------------------------------------
// Field tables (#5014 Phase 2) — moved out of DashboardPage.tsx so the
// fieldset keeps its `.map()` rendering and the placeholders stay in one
// place. One table for the single block-level field (iataCode), one for the
// fields that repeat per broker row (url, tokenAudience, label).
// ---------------------------------------------------------------------------

export interface ObserverBlockFieldDef {
  key: 'iataCode';
  labelKey: string;
  labelFallback: string;
  placeholder: string;
  helpKey: string;
  helpFallback: string;
}

/** Placeholder `MCO` is load-bearing — existing tests query by it. */
export const OBSERVER_BLOCK_FIELDS: readonly ObserverBlockFieldDef[] = [
  {
    key: 'iataCode',
    labelKey: 'meshcore.form.observer_iata',
    labelFallback: 'Observer location (IATA)',
    placeholder: 'MCO',
    helpKey: 'meshcore.form.observer_iata_help',
    helpFallback:
      "Three-letter IATA airport code for where this observer publishes from (e.g. MCO for Central Florida). It becomes the location part of the MQTT topic (meshcore/{IATA}/{PUBLIC_KEY}/packets). It is not a MeshCore RF region or a repeater forwarding scope. Use 'test' only with a local test broker.",
  },
];

export interface ObserverBrokerFieldDef {
  key: 'url' | 'tokenAudience' | 'tokenTtlSeconds' | 'label';
  labelKey: string;
  labelFallback: string;
  placeholder: string;
  helpKey: string;
  helpFallback: string;
}

/**
 * Placeholders `wss://mqtt-us-v1.letsmesh.net:443`, `meshcore-mqtt` and
 * `MeshMapper` are load-bearing — existing tests query by them.
 */
export const OBSERVER_BROKER_FIELDS: readonly ObserverBrokerFieldDef[] = [
  {
    key: 'label',
    labelKey: 'meshcore.form.observer_broker_label',
    labelFallback: 'Label (optional)',
    placeholder: 'MeshMapper',
    helpKey: 'meshcore.form.observer_broker_label_help',
    helpFallback: 'A friendly name shown on the status panel. Never sent to the broker.',
  },
  {
    key: 'url',
    labelKey: 'meshcore.form.observer_broker_url',
    labelFallback: 'Broker URL',
    placeholder: 'wss://mqtt-us-v1.letsmesh.net:443',
    helpKey: 'meshcore.form.observer_broker_url_help',
    helpFallback: 'ws://, wss://, mqtt://, or mqtts://. A bare host:port is accepted and defaults to mqtt://.',
  },
  {
    key: 'tokenAudience',
    labelKey: 'meshcore.form.observer_audience',
    labelFallback: 'Token audience',
    placeholder: 'meshcore-mqtt',
    helpKey: 'meshcore.form.observer_audience_help',
    helpFallback:
      "Must exactly match the broker's expected audience, or authentication is rejected. Ask your region's broker operator.",
  },
  {
    key: 'tokenTtlSeconds',
    labelKey: 'meshcore.form.observer_token_ttl',
    labelFallback: 'Token lifetime (seconds, optional)',
    placeholder: '86400',
    helpKey: 'meshcore.form.observer_token_ttl_help',
    helpFallback:
      'How long each signed token stays valid, 300 to 86400. Leave blank for 24 hours. Set it lower for a broker that rejects long-lived tokens.',
  },
];
