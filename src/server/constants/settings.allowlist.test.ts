/**
 * Per-source settings key allowlist invariants (#4412 Phase 1 WP1).
 *
 * `PER_SOURCE_SETTINGS_KEYS` documents which keys the server reads via
 * `getSettingForSource(...)`. Not every one of those keys is POST-able through
 * `POST /api/settings` — some are written exclusively by a dedicated route or
 * by the server itself. A naive `PER_SOURCE_SETTINGS_KEYS ⊆ VALID_SETTINGS_KEYS`
 * assertion FAILS today for exactly that reason (see spec §4.1) — weakening it
 * to a vacuous subset check would hide real regressions, so this file asserts
 * EXACT equality between the computed gap and a documented, named exemption
 * set (`PER_SOURCE_KEYS_NOT_POSTABLE`).
 *
 * See docs/internal/dev-notes/PER_SOURCE_NODE_DISPLAY_PHASE1_SPEC.md §2, §4.
 */
import { describe, it, expect } from 'vitest';
import {
  VALID_SETTINGS_KEYS,
  PER_SOURCE_SETTINGS_KEYS,
  GLOBAL_ONLY_SETTINGS_KEYS,
  PER_SOURCE_KEYS_NOT_POSTABLE,
} from './settings.js';
import {
  NODE_DISPLAY_SETTING_KEYS,
  NODE_DISPLAY_SEEDED_KEYS,
  AIRCRAFT_NODE_DISPLAY_KEYS,
  SIGN_FLIP_NODE_DISPLAY_KEYS,
} from '../../constants/nodeDisplayDefaults.js';

describe('per-source settings key allowlist invariants', () => {
  it('every per-source key is either POST-able or a documented exemption', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    const missing = PER_SOURCE_SETTINGS_KEYS.filter((k) => !valid.has(k)).sort();
    expect(missing).toEqual([...PER_SOURCE_KEYS_NOT_POSTABLE].sort());
  });

  // §4.2 companion assertion 1: a deny-list entry outside the allowlist is
  // dead weight — it can never match a key in a POST body.
  it('GLOBAL_ONLY_SETTINGS_KEYS is a subset of VALID_SETTINGS_KEYS', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    for (const key of GLOBAL_ONLY_SETTINGS_KEYS) {
      expect(valid.has(key)).toBe(true);
    }
  });

  // §4.2 companion assertion 2: a key in both sets is a direct contradiction
  // — the server reads it per-source AND the deny-list refuses to let it be
  // written per-source. This is the assertion that would catch an over-eager
  // deny-list entry, the one failure mode of the default-allow design.
  it('GLOBAL_ONLY_SETTINGS_KEYS and PER_SOURCE_SETTINGS_KEYS are disjoint', () => {
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    const intersection = [...GLOBAL_ONLY_SETTINGS_KEYS].filter((k) => perSource.has(k));
    expect(intersection).toEqual([]);
  });

  // §4.2 companion assertion 3: THE REGRESSION PIN for the §2.1 audit. These
  // ten keys are written by the frontend into a source namespace and read
  // back from the source-scoped GET, but are never read per-source by server
  // code. Under the deny-list design they must stay POST-able per-source —
  // this pins that a future contributor cannot "tidy up" one of them into
  // GLOBAL_ONLY_SETTINGS_KEYS and silently reintroduce the data-loss bug
  // class §2.1 documents.
  it('GLOBAL_ONLY_SETTINGS_KEYS contains none of the client-only per-source keys from §2.1', () => {
    const clientOnlyPerSourceKeys = [
      'telemetryFavorites',
      'telemetryCustomOrder',
      'dashboardWidgets',
      'dashboardSolarVisibility',
      'dashboardChartYRange',
      'walkaboutSnrBands',
      'autoKeyManagementIntervalMinutes',
      'autoKeyManagementMaxExchanges',
      'autoKeyManagementAutoPurge',
      'autoKeyManagementImmediatePurge',
      'remoteAdminScannerExpirationHours',
      'autoAckTestMessages',
    ];
    for (const key of clientOnlyPerSourceKeys) {
      expect(GLOBAL_ONLY_SETTINGS_KEYS.has(key)).toBe(false);
    }
  });

  // §4.2 companion assertion 4: guards the localStatsIntervalMinutes
  // double-add hazard called out in §3.1(a).
  it('has no duplicate entries within PER_SOURCE_SETTINGS_KEYS or VALID_SETTINGS_KEYS', () => {
    const assertNoDuplicates = (keys: readonly string[]) => {
      const seen = new Set<string>();
      const duplicates: string[] = [];
      for (const key of keys) {
        if (seen.has(key)) duplicates.push(key);
        seen.add(key);
      }
      expect(duplicates).toEqual([]);
    };
    assertNoDuplicates(VALID_SETTINGS_KEYS);
    assertNoDuplicates(PER_SOURCE_SETTINGS_KEYS);
  });

  // §4.2 companion assertion 5: pins the whole point of WP1 by literal name
  // so a future refactor cannot quietly un-scope the Node Display group.
  //
  // As of WP1 (#4412 Phase 2) the canonical list lives in
  // `src/constants/nodeDisplayDefaults.ts` (`NODE_DISPLAY_SETTING_KEYS`) —
  // imported here rather than re-declared, so this test cross-checks that
  // module against the allowlist instead of drifting from it.
  //
  // #5364/#5365 Phase 1 WP5: NODE_DISPLAY_SETTING_KEYS now also carries the
  // three unseeded aircraft-detection keys (§4.6), so this iterates all
  // thirteen, not just the frozen ten.
  it('all Node Display keys (seeded + aircraft) are per-source-postable (in both sets, in neither deny-list)', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    for (const key of NODE_DISPLAY_SETTING_KEYS) {
      expect(perSource.has(key)).toBe(true);
      expect(valid.has(key)).toBe(true);
      expect(GLOBAL_ONLY_SETTINGS_KEYS.has(key)).toBe(false);
      expect(PER_SOURCE_KEYS_NOT_POSTABLE.has(key)).toBe(false);
    }
  });

  // WP1 acceptance: NODE_DISPLAY_SEEDED_KEYS (src/constants/nodeDisplayDefaults.ts)
  // must have exactly ten entries and agree exactly with the allowlist above —
  // no fewer (a key silently dropped from the shared defaults module) and no
  // more (a key added there without also being added to PER_SOURCE_SETTINGS_KEYS).
  // The "exactly ten" count moved here from NODE_DISPLAY_SETTING_KEYS (#5364/
  // #5365 Phase 1 WP5) once that constant grew to include the aircraft keys.
  it('NODE_DISPLAY_SEEDED_KEYS has exactly ten entries, all per-source-postable', () => {
    expect(NODE_DISPLAY_SEEDED_KEYS.length).toBe(10);
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    for (const key of NODE_DISPLAY_SEEDED_KEYS) {
      expect(perSource.has(key)).toBe(true);
    }
  });

  // #5364/#5365 Phase 1 WP5: pins the seeded/routed split itself — the
  // routed set is exactly the frozen ten plus the six aircraft keys (three
  // P1 detection keys, three P2 age-out keys), in
  // that order, with no third source of keys sneaking in.
  // #5363 adds the four sign-flip keys after them.
  it('NODE_DISPLAY_SETTING_KEYS equals NODE_DISPLAY_SEEDED_KEYS + AIRCRAFT_NODE_DISPLAY_KEYS + SIGN_FLIP_NODE_DISPLAY_KEYS', () => {
    expect(NODE_DISPLAY_SETTING_KEYS).toEqual([
      ...NODE_DISPLAY_SEEDED_KEYS,
      ...AIRCRAFT_NODE_DISPLAY_KEYS,
      ...SIGN_FLIP_NODE_DISPLAY_KEYS,
    ]);
    expect(NODE_DISPLAY_SETTING_KEYS.length).toBe(21);
  });

  // `localStatsIntervalMinutes` predates this work item (already read
  // per-source); the other nine are new as of #4412 WP1. Pin the exact count
  // so a future edit can't silently add/remove one.
  it('localStatsIntervalMinutes appears exactly once in PER_SOURCE_SETTINGS_KEYS', () => {
    const count = PER_SOURCE_SETTINGS_KEYS.filter((k) => k === 'localStatsIntervalMinutes').length;
    expect(count).toBe(1);
  });

  // Documentation-only guard: PER_SOURCE_KEYS_NOT_POSTABLE was computed, not
  // guessed — spec §3.1(c) predicted 18 keys, and it has grown one documented
  // exemption at a time since (see the git history of this test for the
  // running count). #5364/#5365 (likely-aircraft, Phase 1 WP1) added
  // `autoFavoriteAircraftStrikes` — the two-strike-sweep bookkeeping written
  // only by `favoritesService.ts` — bringing the count to 25. The other four
  // aircraft keys (`aircraftDetectionEnabled`, `aircraftAglThresholdMeters`,
  // `aircraftMslThresholdMeters`, `autoFavoriteExcludeAircraft`) are POST-able
  // and do NOT belong in this exemption set. Pin the size so a silent drift
  // (e.g. a future PER_SOURCE_SETTINGS_KEYS addition without
  // VALID_SETTINGS_KEYS coverage) surfaces here rather than only in the
  // exact-equality test above.
  it('PER_SOURCE_KEYS_NOT_POSTABLE has the expected size', () => {
    // #5364/#5365 Phase 2 added aircraftAgeOutLastRunAt + aircraftAgeOutLastResult.
    // #5446 added forwardingRules (dedicated automation-gated route only).
    // #5537 added forwardingEnabled (same dedicated route).
    // #5704 added aircraftPositionRequestStarts (persisted hourly cap).
    // #5723 added tracePathScheduleState (persisted trace intervals + cap).
    // #5745 added statusMessageLastVerified (last verified Status Message).
    // MeshCore mention alerts added meshcoreMentionNotifyState (per-sender cooldown).
    // #6011 added reticulumLastAnnounceAt (announce cooldown + periodic timer).
    // #6033 added remoteLocalStatsRetryState (Meshtastic remote-LocalStats
    // retry/cooldown state, server-written per-source JSON blob).
    // #6306 added newNodeAlertLearnUntil + newNodeAlertRate (new-node alert gate).
    // #6282 added meshcoreSenderNameOverride (per-source sender-name allowlist).
    // #4305 added the 8 mqttNative* keys (MQTT-native send; written only by
    // PUT /api/sources/:id/mqtt/native, which clamps the limits).
    // Auto Traceroute added autoTracerouteLastSentAt (persisted last send).
    // Auto Remote LocalStats added remoteLocalStatsLastSentAt (same reason).
    // #6748 added meshcoreAutoFloodSendTimes (persisted rolling flood budget).
    // #6800 added lookupRetentionLastRunAt (lookup-only retention last run).
    // #6365 added autoDeleteByDistanceLastRunAt (distance-delete last run).
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.size).toBe(51);
  });

  // A POST that cleared the last distance-delete run would let the next
  // scheduler restart purge before last run + interval.
  it('autoDeleteByDistanceLastRunAt is server-managed, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('autoDeleteByDistanceLastRunAt')).toBe(true);
    expect(valid.has('autoDeleteByDistanceLastRunAt')).toBe(false);
  });

  // A POST that cleared the last auto-traceroute time would let the next
  // scheduler restart send before last send + interval.
  it('remoteLocalStatsLastSentAt is server-managed, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('remoteLocalStatsLastSentAt')).toBe(true);
    expect(valid.has('remoteLocalStatsLastSentAt')).toBe(false);
  });

  it('autoTracerouteLastSentAt is server-managed, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('autoTracerouteLastSentAt')).toBe(true);
    expect(valid.has('autoTracerouteLastSentAt')).toBe(false);
  });

  // #5101 Phase 3 WP3: the transport-traffic writer's checkpoint is
  // server-managed bookkeeping (transportTrafficService.ts), never a user
  // setting — pin both halves so neither a future POST route nor a dropped
  // exemption entry can silently make it writable.
  it('transportTrafficCheckpoint is a documented exemption, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('transportTrafficCheckpoint')).toBe(true);
    expect(valid.has('transportTrafficCheckpoint')).toBe(false);
  });

  // The automated flood-advert floor must not be clearable from the client:
  // a POST /api/settings that reset it would re-arm an hourly flood.
  it('meshcoreLastFloodAdvertAt is server-managed, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('meshcoreLastFloodAdvertAt')).toBe(true);
    expect(valid.has('meshcoreLastFloodAdvertAt')).toBe(false);
  });

  // #6011: a POST that cleared the last-announce time would clear the
  // Announce now cooldown and re-time the periodic announce.
  it('reticulumLastAnnounceAt is server-managed, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('reticulumLastAnnounceAt')).toBe(true);
    expect(valid.has('reticulumLastAnnounceAt')).toBe(false);
  });

  // #5364/#5365 D19: the two-strike counter must not be resettable from the
  // client — a POST that clears it would let a re-flagged plane get
  // auto-favorited again immediately instead of waiting out two real sweeps.
  it('autoFavoriteAircraftStrikes is server-managed, never client-postable', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('autoFavoriteAircraftStrikes')).toBe(true);
    expect(valid.has('autoFavoriteAircraftStrikes')).toBe(false);
    expect(perSource.has('autoFavoriteAircraftStrikes')).toBe(true);
  });

  // #5364/#5365: the other four aircraft keys ARE ordinary POST-able
  // per-source settings — only the strikes bookkeeping is exempt.
  it('the four aircraft detection/exclusion keys are per-source-postable, not exempt', () => {
    const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
    const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
    for (const key of [
      'aircraftDetectionEnabled',
      'aircraftAglThresholdMeters',
      'aircraftMslThresholdMeters',
      'autoFavoriteExcludeAircraft',
    ]) {
      expect(valid.has(key)).toBe(true);
      expect(perSource.has(key)).toBe(true);
      expect(PER_SOURCE_KEYS_NOT_POSTABLE.has(key)).toBe(false);
      expect(GLOBAL_ONLY_SETTINGS_KEYS.has(key)).toBe(false);
    }
  });

  // #5759: MeshCore reactions settings.
  it('meshcoreReactionsInboundEnabled is per-source and POST-able', () => {
    const key = 'meshcoreReactionsInboundEnabled';
    expect((VALID_SETTINGS_KEYS as readonly string[]).includes(key)).toBe(true);
    expect((PER_SOURCE_SETTINGS_KEYS as readonly string[]).includes(key)).toBe(true);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has(key)).toBe(false);
    expect(GLOBAL_ONLY_SETTINGS_KEYS.has(key)).toBe(false);
  });

  it('meshcoreReactionsOutboundEnabled is per-source and POST-able', () => {
    const key = 'meshcoreReactionsOutboundEnabled';
    expect((VALID_SETTINGS_KEYS as readonly string[]).includes(key)).toBe(true);
    expect((PER_SOURCE_SETTINGS_KEYS as readonly string[]).includes(key)).toBe(true);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has(key)).toBe(false);
    expect(GLOBAL_ONLY_SETTINGS_KEYS.has(key)).toBe(false);
  });

  it('meshcoreReactionsAckOnReceive is global-only', () => {
    const key = 'meshcoreReactionsAckOnReceive';
    expect((VALID_SETTINGS_KEYS as readonly string[]).includes(key)).toBe(true);
    expect(GLOBAL_ONLY_SETTINGS_KEYS.has(key)).toBe(true);
    expect((PER_SOURCE_SETTINGS_KEYS as readonly string[]).includes(key)).toBe(false);
  });

it('statusMessageReapplyAfterReboot is user-postable and per-source; statusMessageLastVerified is server-only (#5745)', () => {
const perSource = new Set<string>(PER_SOURCE_SETTINGS_KEYS as readonly string[]);
const valid = new Set<string>(VALID_SETTINGS_KEYS as readonly string[]);
expect(perSource.has('statusMessageReapplyAfterReboot')).toBe(true);
expect(valid.has('statusMessageReapplyAfterReboot')).toBe(true);
expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('statusMessageReapplyAfterReboot')).toBe(false);
expect(perSource.has('statusMessageLastVerified')).toBe(true);
expect(valid.has('statusMessageLastVerified')).toBe(false);
expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('statusMessageLastVerified')).toBe(true);
});
});

describe('securityDeadNodeDays (P7a #6254)', () => {
  it('is POST-able and per-source', async () => {
    const { isValidSecurityDeadNodeDays, resolveSecurityDeadNodeDays } = await import('./settings.js');
    expect((VALID_SETTINGS_KEYS as readonly string[]).includes('securityDeadNodeDays')).toBe(true);
    expect((PER_SOURCE_SETTINGS_KEYS as readonly string[]).includes('securityDeadNodeDays')).toBe(true);
    expect(PER_SOURCE_KEYS_NOT_POSTABLE.has('securityDeadNodeDays')).toBe(false);
    expect(['1', '14', '365', 30].every(isValidSecurityDeadNodeDays)).toBe(true);
    expect(['0', '366', '-1', '1.5', 'abc', '', null, undefined].some(isValidSecurityDeadNodeDays)).toBe(false);
    // defaults are applied by the reader, never stored
    expect(resolveSecurityDeadNodeDays(null, false)).toBe(7);
    expect(resolveSecurityDeadNodeDays(undefined, true)).toBe(14);
    expect(resolveSecurityDeadNodeDays('bad', true)).toBe(14);
    expect(resolveSecurityDeadNodeDays('30', true)).toBe(30);
    expect(resolveSecurityDeadNodeDays('30', false)).toBe(30);
  });
});
