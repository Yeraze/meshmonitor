/**
 * MeshCore "query this node for telemetry" cascade (#6599).
 *
 * The Dashboard's Add Widget node picker offers to ask a node for telemetry
 * when MeshMonitor has none. For MeshCore the user-approved policy is the
 * same shape as the DM retry cadence in `meshcoreManager.ts` (#3977, MeshCore
 * FAQ §5.3): try the known path, then reset the path and flood once.
 *
 *   tries 1-3: direct, on the contact's known out-path
 *   try 4:     reset the path (CMD_RESET_PATH), then one flood
 *
 * The caller holds ONE manual mesh-TX slot for the whole cascade, so the
 * per-source 60 s floor and the one-in-flight-per-user queue rule apply
 * between cascades, not between tries. Each try waits out its own
 * response timeout (the request call returns only once the reply arrived or
 * the firmware-estimated timeout passed); there is no extra sleep.
 *
 * A contact with no known path floods on every send anyway, so the direct
 * tries are skipped and the cascade sends the single flood try only: three
 * "direct" tries would be three floods.
 *
 * Dependency-free on purpose: the route wires the manager and scheduler in
 * through `deps`, and the test drives it with plain stubs. No RF here.
 */

/** Direct tries on the known path before the flood (user-approved, #6599). */
export const TELEMETRY_QUERY_DIRECT_TRIES = 3;
/** Flood tries after the path reset (user-approved, #6599). */
export const TELEMETRY_QUERY_FLOOD_TRIES = 1;

export type TelemetryQueryRoute = 'direct' | 'flood';

export interface TelemetryQueryAttempt {
  route: TelemetryQueryRoute;
  written: number;
}

export interface TelemetryQueryCascadeDeps {
  /** True when the contact has a known out-path (a direct send is possible). */
  hasKnownPath: () => boolean;
  /** Send one telemetry request and wait for its reply or timeout. */
  attempt: () => Promise<{ written: number; sources: string[] }>;
  /** Clear the cached path so the next send floods. False = could not reset. */
  resetPath: () => Promise<boolean>;
  /**
   * Called before every try after the first. The route re-stamps the mesh-TX
   * floor here so the 60 s gap runs from the cascade's LAST send, and the
   * scheduler cannot slip a request in between tries.
   */
  beforeRetry?: () => void;
  /** False stops the cascade before the next try (client gone, disconnected). */
  shouldContinue?: () => boolean;
}

export interface TelemetryQueryCascadeResult {
  written: number;
  sources: string[];
  attempts: TelemetryQueryAttempt[];
  /** True when the cascade reset the contact's path for the flood try. */
  pathReset: boolean;
  /** Why the cascade stopped with no data, when it did not run every try. */
  stoppedEarly?: 'reset_failed' | 'cancelled';
}

export async function runTelemetryQueryCascade(
  deps: TelemetryQueryCascadeDeps,
): Promise<TelemetryQueryCascadeResult> {
  const attempts: TelemetryQueryAttempt[] = [];
  let pathReset = false;
  const canGo = () => (deps.shouldContinue ? deps.shouldContinue() : true);

  const tryOnce = async (route: TelemetryQueryRoute) => {
    if (attempts.length > 0) deps.beforeRetry?.();
    const r = await deps.attempt();
    attempts.push({ route, written: r.written });
    return r;
  };

  const directTries = deps.hasKnownPath() ? TELEMETRY_QUERY_DIRECT_TRIES : 0;
  for (let i = 0; i < directTries; i++) {
    if (!canGo()) return { written: 0, sources: [], attempts, pathReset, stoppedEarly: 'cancelled' };
    const r = await tryOnce('direct');
    if (r.written > 0) return { written: r.written, sources: r.sources, attempts, pathReset };
  }

  for (let i = 0; i < TELEMETRY_QUERY_FLOOD_TRIES; i++) {
    if (!canGo()) return { written: 0, sources: [], attempts, pathReset, stoppedEarly: 'cancelled' };
    // Only a contact that HAD a path needs the reset; without one the send
    // already floods. Like the DM retry: no reset, no flood.
    if (directTries > 0 && !pathReset) {
      pathReset = await deps.resetPath();
      if (!pathReset) return { written: 0, sources: [], attempts, pathReset, stoppedEarly: 'reset_failed' };
    }
    const r = await tryOnce('flood');
    if (r.written > 0) return { written: r.written, sources: r.sources, attempts, pathReset };
  }

  return { written: 0, sources: [], attempts, pathReset };
}

/**
 * Whether a MeshCore contact's stored `pathLen` describes a usable out-path.
 * `null`/negative and the 0xFF sentinel mean "unknown, send floods"; 0 is a
 * direct neighbour (zero-hop path, still a direct send).
 */
export function meshcoreContactHasKnownPath(contact: { pathLen?: number | null } | undefined | null): boolean {
  const p = contact?.pathLen;
  return typeof p === 'number' && p >= 0 && p !== 0xff;
}
