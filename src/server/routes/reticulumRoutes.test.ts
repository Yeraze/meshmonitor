/**
 * Reticulum route tests (#3960 Phase 1a WP6)
 *
 * Uses the real-middleware harness (createRouteTestApp) per CLAUDE.md — no
 * vi.mock('../../services/database.js'). Only sourceManagerRegistry is
 * mocked (mirrors every other route test file: it must not attempt a real
 * bridge connection), and isReticulumManager runs for real against the
 * mocked manager's plain `sourceType` field.
 *
 * Route profile:
 *   Mounted at /api/sources/:id/reticulum via a parent sourceRouter
 *   (mergeParams so requirePermission can read :id).
 *   GET /status uses optionalAuth() only (mirrors MeshCore's status
 *   endpoint) — no permission grant required.
 *   Every other endpoint uses requirePermission('nodes', 'read'|'write',
 *   { sourceIdFrom: 'params.id' }).
 *
 * Disconnected-source semantics (build spec §3.7, the key behavioral
 * difference from MeshCore): the guard NEVER 404s on a missing manager.
 * `GET /status` reports connected:false; every read endpoint keeps serving
 * persisted rows regardless of manager presence.
 *
 * **Resource choice (post-review correction).** The build spec originally
 * called for the `'sources'` resource, which is a GLOBAL resource (absent
 * from `SOURCEY_RESOURCES` in `src/types/permission.ts`) — for a global
 * resource, `databaseService.checkPermissionAsync` ignores the resolved
 * `sourceId` for matching, so a grant on one source would have authorized
 * every source, a real per-source access-control gap under CLAUDE.md's
 * "Permissions are per-source" rule. `'nodes'` IS a sourcey resource and is
 * the same one `atakRoutes.ts` uses for its per-source contact/node-list
 * reads — the direct analog to Reticulum's per-source destination list — so
 * these tests grant/deny `nodes:read`/`nodes:write` and assert genuine
 * cross-source 403s (a `nodes:read` grant on sourceA does NOT authorize
 * sourceB), not just data-layer isolation.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Router } from 'express';

// Non-DB mock: sourceManagerRegistry must not attempt a real bridge
// connection. Individual tests configure getManager's return value.
vi.mock('../sourceManagerRegistry.js', () => ({
  sourceManagerRegistry: {
    getManager: vi.fn(),
  },
}));

import reticulumRoutes from './reticulumRoutes.js';
import { sourceManagerRegistry } from '../sourceManagerRegistry.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';
import { ReticulumBridgeError } from '../reticulumBridgeClient.js';
import { messageLimiter } from '../middleware/rateLimiters.js';
import type { FailureCode } from '../reticulumProtocol.js';
import {
  reticulumInterfaceNodeId,
  reticulumInterfaceNodeNum,
  RETICULUM_IFACE_TX_RATE,
  RETICULUM_IFACE_RX_RATE,
} from '../services/reticulumTelemetry.js';

const mockGetManager = sourceManagerRegistry.getManager as ReturnType<typeof vi.fn>;

/** Minimal stand-in for ReticulumManager — only what the guard/status route touch. */
function fakeConnectedManager(
  sourceId: string,
  versions: { bridgeVersion?: string | null; rnsVersion?: string | null } = {},
) {
  return {
    sourceId,
    sourceType: 'reticulum',
    isConnected: () => true,
    getStatus: () => ({ sourceId, sourceName: sourceId, sourceType: 'reticulum', connected: true }),
    getBridgeVersion: () => versions.bridgeVersion ?? null,
    getRnsVersion: () => versions.rnsVersion ?? null,
  };
}

describe('Reticulum routes', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({
      // Match production wiring: parent router with :id, child reticulum router.
      mount: (app) => {
        const sourceRouter = Router();
        sourceRouter.use('/:id/reticulum', reticulumRoutes);
        app.use('/api/sources', sourceRouter);
      },
    });

    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    // No grants at all for sourceB — proves per-source isolation.

    mockGetManager.mockReset();
    mockGetManager.mockReturnValue(undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await harness.cleanup();
  });

  // ── GET /status ──────────────────────────────────────────────────────────

  describe('GET /:id/reticulum/status', () => {
    it('returns connected:false when no manager is registered (disconnected source)', async () => {
      mockGetManager.mockReturnValue(undefined);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data.connected).toBe(false);
      expect(res.body.data.interfaceCount).toBe(0);
      expect(res.body.data.destinationCount).toBe(0);
    });

    it('returns connected:true when a Reticulum manager is registered', async () => {
      mockGetManager.mockReturnValue(fakeConnectedManager(harness.sourceA));
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
      expect(res.body.data.connected).toBe(true);
    });

    it('includes rnsVersion/bridgeVersion when the manager has cached them (WP-B)', async () => {
      mockGetManager.mockReturnValue(
        fakeConnectedManager(harness.sourceA, { bridgeVersion: '0.1.0', rnsVersion: '1.4.2' }),
      );
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
      expect(res.body.data.bridgeVersion).toBe('0.1.0');
      expect(res.body.data.rnsVersion).toBe('1.4.2');
    });

    it('reports rnsVersion/bridgeVersion as null when a manager is registered but hasn\'t handshaken yet', async () => {
      mockGetManager.mockReturnValue(fakeConnectedManager(harness.sourceA));
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
      expect(res.body.data.bridgeVersion).toBeNull();
      expect(res.body.data.rnsVersion).toBeNull();
    });

    it('omits rnsVersion/bridgeVersion when no manager is registered (disconnected source)', async () => {
      mockGetManager.mockReturnValue(undefined);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
      expect(res.body.data.bridgeVersion).toBeUndefined();
      expect(res.body.data.rnsVersion).toBeUndefined();
    });

    it('reflects seeded destination/interface counts', async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, { destinationHash: 'aa'.repeat(16) });
      await harness.db.reticulum.upsertInterface(harness.sourceA, {
        interfaceName: 'tcp0',
        status: 'up',
        online: true,
        txBytes: 10,
        rxBytes: 20,
      });
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
      expect(res.body.data.destinationCount).toBe(1);
      expect(res.body.data.interfaceCount).toBe(1);
    });

    it('does not require a permission grant (optionalAuth only) — anonymous still gets 200', async () => {
      const agent = await harness.loginAs(null);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/status`);
      expect(res.status).toBe(200);
    });
  });

  // ── GET /destinations ────────────────────────────────────────────────────

  describe('GET /:id/reticulum/destinations', () => {
    beforeEach(async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, {
        destinationHash: 'a1'.repeat(16),
        displayName: 'Source A dest',
      });
      await harness.db.reticulum.upsertDestination(harness.sourceB, {
        destinationHash: 'b1'.repeat(16),
        displayName: 'Source B dest',
      });
    });

    it('lists the requested source\'s destinations, never the other source\'s (data-layer isolation)', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations`);
      expect(res.status).toBe(200);
      const hashes = res.body.data.map((d: { destinationHash: string }) => d.destinationHash);
      expect(hashes).toContain('a1'.repeat(16));
      expect(hashes).not.toContain('b1'.repeat(16));
    });

    it('nulls a stored name decoded from binary announce data (#6732)', async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, {
        destinationHash: 'a2'.repeat(16),
        displayName: 'lxmd 1.3.1\u0001\ufffd\ufffd',
      });
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations`);
      expect(res.status).toBe(200);
      const byHash = new Map(
        res.body.data.map((d: { destinationHash: string; displayName: string | null }) => [d.destinationHash, d.displayName]),
      );
      expect(byHash.get('a2'.repeat(16))).toBeNull();
      expect(byHash.get('a1'.repeat(16))).toBe('Source A dest');

      const single = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations/${'a2'.repeat(16)}`);
      expect(single.status).toBe(200);
      expect(single.body.data.displayName).toBeNull();
    });

    it('403s when the user holds no `nodes:read` grant at all', async () => {
      await harness.revokeAll(harness.limited.id);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations`);
      expect(res.status).toBe(403);
    });

    it('403s for a source the user has no grant on (real per-source access control — `nodes` is sourcey)', async () => {
      // limited holds nodes:read on sourceA ONLY (outer beforeEach). Unlike
      // the pre-review `'sources'` resource, `'nodes'` IS in SOURCEY_RESOURCES,
      // so checkPermissionAsync does an exact (resource, sourceId) match — a
      // grant on sourceA must NOT authorize sourceB.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/destinations`);
      expect(res.status).toBe(403);
    });

    it('admin sees both sources independently (no cross-source leak)', async () => {
      const agentA = await harness.loginAs(harness.admin);
      const resA = await agentA.get(`/api/sources/${harness.sourceA}/reticulum/destinations`);
      const hashesA = resA.body.data.map((d: { destinationHash: string }) => d.destinationHash);
      expect(hashesA).toContain('a1'.repeat(16));
      expect(hashesA).not.toContain('b1'.repeat(16));

      const agentB = await harness.loginAs(harness.admin);
      const resB = await agentB.get(`/api/sources/${harness.sourceB}/reticulum/destinations`);
      const hashesB = resB.body.data.map((d: { destinationHash: string }) => d.destinationHash);
      expect(hashesB).toContain('b1'.repeat(16));
      expect(hashesB).not.toContain('a1'.repeat(16));
    });

    it('serves persisted rows even with no manager registered (disconnected source)', async () => {
      mockGetManager.mockReturnValue(undefined);
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations`);
      expect(res.status).toBe(200);
      expect(res.body.data.map((d: { destinationHash: string }) => d.destinationHash)).toContain('a1'.repeat(16));
    });
  });

  // ── GET /destinations/:hash ──────────────────────────────────────────────

  describe('GET /:id/reticulum/destinations/:hash', () => {
    const hash = 'c3'.repeat(16);

    beforeEach(async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, { destinationHash: hash });
    });

    it('returns the destination when it exists', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations/${hash}`);
      expect(res.status).toBe(200);
      expect(res.body.data.destinationHash).toBe(hash);
    });

    it('404s for an unknown hash', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations/${'ff'.repeat(16)}`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('DESTINATION_NOT_FOUND');
    });

    it('404s (not leaked) when the hash exists only on the other source', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/destinations/${hash}`);
      expect(res.status).toBe(404);
    });
  });

  // ── POST /destinations/:hash/favorite ────────────────────────────────────

  describe('POST /:id/reticulum/destinations/:hash/favorite', () => {
    const hash = 'd4'.repeat(16);

    beforeEach(async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, { destinationHash: hash });
    });

    it('sets the favorite flag for an authorised write', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/reticulum/destinations/${hash}/favorite`)
        .send({ favorite: true });
      expect(res.status).toBe(200);
      expect(res.body.data.isFavorite).toBe(true);

      const row = await harness.db.reticulum.getDestination(harness.sourceA, hash);
      expect(row?.isFavorite).toBe(true);
    });

    it('403s on read-only grant (write required)', async () => {
      // limited has nodes:read only on sourceA (outer beforeEach) — no write grant.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/reticulum/destinations/${hash}/favorite`)
        .send({ favorite: true });
      expect(res.status).toBe(403);
    });

    it('403s on a write grant for a different source (real per-source access control)', async () => {
      // nodes:write on sourceB does not authorize a write against sourceA.
      await harness.grant(harness.limited.id, 'nodes', 'write', harness.sourceB);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/reticulum/destinations/${hash}/favorite`)
        .send({ favorite: true });
      expect(res.status).toBe(403);
    });

    it('400s on a non-boolean body', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/reticulum/destinations/${hash}/favorite`)
        .send({ favorite: 'yes' });
      expect(res.status).toBe(400);
    });

    it('404s for an unknown destination', async () => {
      const agent = await harness.loginAs(harness.admin);
      const res = await agent
        .post(`/api/sources/${harness.sourceA}/reticulum/destinations/${'ee'.repeat(16)}/favorite`)
        .send({ favorite: true });
      expect(res.status).toBe(404);
    });
  });

  // ── GET /interfaces ──────────────────────────────────────────────────────

  describe('GET /:id/reticulum/interfaces', () => {
    beforeEach(async () => {
      await harness.db.reticulum.upsertInterface(harness.sourceA, {
        interfaceName: 'tcp-a',
        status: 'up',
        online: true,
        txBytes: 100,
        rxBytes: 200,
      });
      await harness.db.reticulum.upsertInterface(harness.sourceB, {
        interfaceName: 'tcp-b',
        status: 'up',
        online: true,
        txBytes: 1,
        rxBytes: 2,
      });
    });

    it('lists the requested source\'s interfaces, never the other source\'s (data-layer isolation)', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/interfaces`);
      expect(res.status).toBe(200);
      const names = res.body.data.map((i: { interfaceName: string }) => i.interfaceName);
      expect(names).toContain('tcp-a');
      expect(names).not.toContain('tcp-b');
    });

    it('403s for a source the user has no grant on (real per-source access control)', async () => {
      // limited holds nodes:read on sourceA ONLY — nodes is sourcey, so this
      // must be denied for sourceB rather than falling back to any grant.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/interfaces`);
      expect(res.status).toBe(403);
    });

    it('403s when the user holds no `nodes:read` grant at all', async () => {
      await harness.revokeAll(harness.limited.id);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/interfaces`);
      expect(res.status).toBe(403);
    });

    it('returns the live RNode gauges when present and null when absent (#6120)', async () => {
      // An RNode interface the bridge reported gauges for...
      await harness.db.reticulum.upsertInterface(harness.sourceA, {
        interfaceName: 'rnode-a',
        interfaceType: 'RNodeInterface',
        status: 'up',
        online: true,
        txBytes: 1460,
        rxBytes: 54020,
        airtimeShort: 0,
        airtimeLong: 0.12,
        channelLoadShort: 2.44,
        channelLoadLong: 1.15,
        noiseFloor: -109,
        interference: -86,
        interferenceLastTs: 1_700_000_000,
        interferenceLastDbm: -86,
        cpuLoad: 4.2,
        batteryState: 'discharging',
        batteryPercent: 100,
      });
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/interfaces`);
      expect(res.status).toBe(200);
      const rows: Array<Record<string, unknown>> = res.body.data;
      const rnode = rows.find((i) => i.interfaceName === 'rnode-a');
      expect(rnode).toBeDefined();
      expect(rnode!.airtimeLong).toBe(0.12);
      expect(rnode!.channelLoadShort).toBe(2.44);
      expect(rnode!.noiseFloor).toBe(-109);
      expect(rnode!.interference).toBe(-86);
      expect(rnode!.interferenceLastTs).toBe(1_700_000_000);
      expect(rnode!.interferenceLastDbm).toBe(-86);
      expect(rnode!.cpuLoad).toBe(4.2);
      expect(rnode!.batteryState).toBe('discharging');
      expect(rnode!.batteryPercent).toBe(100);

      // ...while the plain tcp-a interface (seeded without gauges) reports null.
      const tcp = rows.find((i) => i.interfaceName === 'tcp-a');
      expect(tcp).toBeDefined();
      expect(tcp!.airtimeShort).toBeNull();
      expect(tcp!.channelLoadLong).toBeNull();
      expect(tcp!.noiseFloor).toBeNull();
      expect(tcp!.batteryState).toBeNull();
      expect(tcp!.batteryPercent).toBeNull();
    });
  });

  // ── GET /interfaces/:name/history ────────────────────────────────────────

  describe('GET /:id/reticulum/interfaces/:name/history', () => {
    const ifaceName = 'tcp-hist';

    beforeEach(async () => {
      await harness.db.reticulum.upsertInterface(harness.sourceA, {
        interfaceName: ifaceName,
        status: 'up',
        online: true,
        txBytes: 100,
        rxBytes: 200,
      });

      const nodeId = reticulumInterfaceNodeId(ifaceName);
      const nodeNum = reticulumInterfaceNodeNum(ifaceName);
      const now = Date.now();
      await harness.db.telemetry.insertTelemetryBatch(
        [
          { nodeId, nodeNum, telemetryType: RETICULUM_IFACE_TX_RATE, timestamp: now - 1000, value: 42, unit: 'B/s', createdAt: now },
          { nodeId, nodeNum, telemetryType: RETICULUM_IFACE_RX_RATE, timestamp: now - 500, value: 84, unit: 'B/s', createdAt: now },
        ],
        harness.sourceA,
      );
    });

    it('returns throughput samples for a known interface', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/interfaces/${ifaceName}/history`);
      expect(res.status).toBe(200);
      expect(res.body.data.interfaceName).toBe(ifaceName);
      expect(res.body.data.samples.length).toBe(2);
      const types = res.body.data.samples.map((s: { telemetryType: string }) => s.telemetryType).sort();
      expect(types).toEqual([RETICULUM_IFACE_RX_RATE, RETICULUM_IFACE_TX_RATE]);
    });

    it('404s for an unknown interface name', async () => {
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/interfaces/does-not-exist/history`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('INTERFACE_NOT_FOUND');
    });

    it('404s (not leaked) when the interface exists only on the other source (admin, real data-layer check)', async () => {
      // Admin bypasses requirePermission, so this exercises the DB query
      // itself: the interface was only upserted under sourceA, so sourceB's
      // scoped getInterface() lookup finds nothing.
      const agent = await harness.loginAs(harness.admin);
      const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/interfaces/${ifaceName}/history`);
      expect(res.status).toBe(404);
      expect(res.body.code).toBe('INTERFACE_NOT_FOUND');
    });

    it('403s for a source the user has no grant on (real per-source access control)', async () => {
      // limited holds nodes:read on sourceA ONLY — denied for sourceB before
      // the handler (and thus the DB) is ever reached.
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/interfaces/${ifaceName}/history`);
      expect(res.status).toBe(403);
    });

    it('403s when the user holds no `nodes:read` grant at all', async () => {
      await harness.revokeAll(harness.limited.id);
      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/interfaces/${ifaceName}/history`);
      expect(res.status).toBe(403);
    });
  });

  // ── GET /destinations?positioned=true ────────────────────────────────────

  describe('GET /:id/reticulum/destinations?positioned=true', () => {
    it('returns only destinations carrying a position sample, newest-first', async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, { destinationHash: 'e1'.repeat(16) });
      await harness.db.reticulum.upsertDestination(harness.sourceA, { destinationHash: 'e2'.repeat(16) });
      await harness.db.reticulum.updateDestinationPosition(harness.sourceA, {
        destinationHash: 'e2'.repeat(16),
        latitude: 37.7749,
        longitude: -122.4194,
        positionUpdatedAt: Date.now(),
      });

      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations?positioned=true`);
      expect(res.status).toBe(200);
      const hashes = res.body.data.map((d: { destinationHash: string }) => d.destinationHash);
      expect(hashes).toEqual(['e2'.repeat(16)]);
    });

    it('nulls a stored binary-decoded name on the positioned path too (#6732)', async () => {
      await harness.db.reticulum.upsertDestination(harness.sourceA, {
        destinationHash: 'e3'.repeat(16),
        displayName: 'BackboneInterface\u0001\ufffd',
      });
      await harness.db.reticulum.updateDestinationPosition(harness.sourceA, {
        destinationHash: 'e3'.repeat(16),
        latitude: 37.7749,
        longitude: -122.4194,
        positionUpdatedAt: Date.now(),
      });

      const agent = await harness.loginAs(harness.limited);
      const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/destinations?positioned=true`);
      expect(res.status).toBe(200);
      const row = res.body.data.find((d: { destinationHash: string }) => d.destinationHash === 'e3'.repeat(16));
      expect(row).toBeDefined();
      expect(row.displayName).toBeNull();
    });
  });

  // ── Path table + fleet monitoring: probe / remote status (#3960 Phase 4 WP3) ──

  describe('Reticulum path table + fleet monitoring routes', () => {
    function fakeFleetManager(
      overrides: {
        probe?: (destinationHash: string, timeoutS?: number) => Promise<unknown>;
        getRemoteStatus?: (destinationHash: string, timeoutS?: number) => Promise<unknown>;
      } = {},
    ) {
      return {
        sourceId: harness.sourceA,
        sourceType: 'reticulum',
        isConnected: () => true,
        getStatus: () => ({ sourceId: harness.sourceA, sourceName: harness.sourceA, sourceType: 'reticulum', connected: true }),
        getBridgeVersion: () => null,
        getRnsVersion: () => null,
        probe:
          overrides.probe ??
          (async (destinationHash: string) => ({
            type: 'probe_result',
            destinationHash,
            ok: true,
            rttMs: 100,
            hops: 1,
            error: null,
          })),
        getRemoteStatus:
          overrides.getRemoteStatus ??
          (async (destinationHash: string) => ({
            type: 'remote_status',
            destinationHash,
            ok: true,
            status: { interfaces: [], linkCount: 0 },
            path: [],
            error: null,
          })),
      };
    }

    // ── GET /paths ────────────────────────────────────────────────────────

    describe('GET /:id/reticulum/paths', () => {
      beforeEach(async () => {
        await harness.db.reticulum.replacePaths(harness.sourceA, [
          {
            destinationHash: 'a1'.repeat(16),
            viaHash: 'v1'.repeat(16),
            hops: 1,
            interfaceName: 'tcp0',
            expiresAt: Date.now() + 60_000,
            updatedAt: Date.now(),
          },
        ]);
        await harness.db.reticulum.replacePaths(harness.sourceB, [
          {
            destinationHash: 'b1'.repeat(16),
            viaHash: 'v2'.repeat(16),
            hops: 1,
            interfaceName: 'tcp0',
            expiresAt: Date.now() + 60_000,
            updatedAt: Date.now(),
          },
        ]);
      });

      it("lists the requested source's paths, never the other source's (data-layer isolation)", async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/paths`);
        expect(res.status).toBe(200);
        const hashes = res.body.data.map((p: { destinationHash: string }) => p.destinationHash);
        expect(hashes).toContain('a1'.repeat(16));
        expect(hashes).not.toContain('b1'.repeat(16));
      });

      it('serves persisted rows even with no manager registered (disconnected source)', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/paths`);
        expect(res.status).toBe(200);
        expect(res.body.data.map((p: { destinationHash: string }) => p.destinationHash)).toContain('a1'.repeat(16));
      });

      it('403s for a source the user has no `nodes:read` grant on (real per-source access control)', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/paths`);
        expect(res.status).toBe(403);
      });

      it('403s when the user holds no `nodes:read` grant at all', async () => {
        await harness.revokeAll(harness.limited.id);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/paths`);
        expect(res.status).toBe(403);
      });
    });

    // ── POST /paths/probe ────────────────────────────────────────────────

    describe('POST /:id/reticulum/paths/probe', () => {
      beforeEach(async () => {
        // Outer describe already granted nodes:read on sourceA; revoke first
        // since (user, resource, sourceId) is unique — write tests need
        // write only (mirrors the POST /messages precedent above).
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'nodes', 'write', harness.sourceA);
      });

      it('probes via manager.probe and returns the probe_result envelope', async () => {
        const probe = vi
          .fn()
          .mockResolvedValue({ type: 'probe_result', destinationHash: 'aa'.repeat(16), ok: true, rttMs: 50, hops: 2, error: null });
        mockGetManager.mockReturnValue(fakeFleetManager({ probe }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16), timeoutS: 10 });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ ok: true, rttMs: 50, hops: 2 });
        expect(probe).toHaveBeenCalledWith('aa'.repeat(16), 10);
      });

      it('a clean ok:false probe result is still a 200 (not an error)', async () => {
        mockGetManager.mockReturnValue(
          fakeFleetManager({
            probe: async () => ({ type: 'probe_result', destinationHash: 'aa'.repeat(16), ok: false, rttMs: null, hops: null, error: 'no path to destination' }),
          }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16) });
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ ok: false });
      });

      it('400s on a missing destinationHash', async () => {
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`).send({});
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_DESTINATION_HASH');
      });

      it('400s on a non-hex destinationHash', async () => {
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'not-hex!!' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_DESTINATION_HASH');
      });

      it('400s on an out-of-bounds timeoutS', async () => {
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16), timeoutS: 999 });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_TIMEOUT');
      });

      it('409s with SOURCE_NOT_CONNECTED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16) });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
      });

      it('502s with the bridge-typed code for a PROBE_FAILED bridge failure', async () => {
        mockGetManager.mockReturnValue(
          fakeFleetManager({
            probe: async () => {
              throw new ReticulumBridgeError('PROBE_FAILED' as FailureCode, 'malformed destination hash');
            },
          }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16) });
        expect(res.status).toBe(502);
        expect(res.body.code).toBe('PROBE_FAILED');
      });

      it('403s when the user holds no `nodes:write` grant', async () => {
        await harness.revokeAll(harness.limited.id);
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16) });
        expect(res.status).toBe(403);
      });

      it('403s for a source the user has no `nodes:write` grant on (real per-source access control)', async () => {
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceB}/reticulum/paths/probe`)
          .send({ destinationHash: 'aa'.repeat(16) });
        expect(res.status).toBe(403);
      });
    });

    // ── GET /remote-status/:hash ────────────────────────────────────────

    describe('GET /:id/reticulum/remote-status/:hash', () => {
      const hash = 'bb'.repeat(16);

      it('queries via manager.getRemoteStatus and returns the remote_status envelope', async () => {
        const getRemoteStatus = vi.fn().mockResolvedValue({
          type: 'remote_status',
          destinationHash: hash,
          ok: true,
          status: { interfaces: [], linkCount: 1 },
          path: [],
          error: null,
        });
        mockGetManager.mockReturnValue(fakeFleetManager({ getRemoteStatus }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/remote-status/${hash}?timeoutS=20`);
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ ok: true });
        expect(getRemoteStatus).toHaveBeenCalledWith(hash, 20);
      });

      it('400s on a non-hex hash', async () => {
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/remote-status/not-hex!!`);
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_DESTINATION_HASH');
      });

      it('409s with SOURCE_NOT_CONNECTED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/remote-status/${hash}`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
      });

      it('403s (REMOTE_MANAGEMENT_DENIED-mapped) when the bridge denies the remote-management query', async () => {
        mockGetManager.mockReturnValue(
          fakeFleetManager({
            getRemoteStatus: async () => {
              throw new ReticulumBridgeError('REMOTE_MANAGEMENT_DENIED' as FailureCode, 'link did not establish');
            },
          }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/remote-status/${hash}`);
        expect(res.status).toBe(403);
        expect(res.body.code).toBe('REMOTE_MANAGEMENT_DENIED');
      });

      it('502s with the bridge-typed code for a REMOTE_STATUS_FAILED bridge failure', async () => {
        mockGetManager.mockReturnValue(
          fakeFleetManager({
            getRemoteStatus: async () => {
              throw new ReticulumBridgeError('REMOTE_STATUS_FAILED' as FailureCode, 'unexpected RNS-layer failure');
            },
          }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/remote-status/${hash}`);
        expect(res.status).toBe(502);
        expect(res.body.code).toBe('REMOTE_STATUS_FAILED');
      });

      it('403s for a source the user has no `nodes:read` grant on (real per-source access control)', async () => {
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/remote-status/${hash}`);
        expect(res.status).toBe(403);
      });

      it('403s when the user holds no `nodes:read` grant at all', async () => {
        await harness.revokeAll(harness.limited.id);
        mockGetManager.mockReturnValue(fakeFleetManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/remote-status/${hash}`);
        expect(res.status).toBe(403);
      });
    });
  });

  // ── Own-mode RNode radio config / device info (#3960 Phase 3 WP1/WP4) ──

  describe('Reticulum own-mode radio config / device info routes', () => {
    const radioConfigReply = {
      type: 'radio_config',
      frequency: 914_875_000,
      bandwidth: 125_000,
      spreadingFactor: 8,
      codingRate: 5,
      txPower: 17,
      stAlock: null,
      ltAlock: null,
      radioState: true,
    };
    const deviceInfoReply = {
      type: 'device_info',
      firmwareVersion: '1.52',
      mcu: 30,
      platform: 128,
      chipTemp: 34,
      csma: { cwBand: 2, cwMin: 3, cwMax: 8 },
      phy: { symbolTimeMs: 32.768, symbolRate: 976, preambleSymbols: 12, preambleTimeMs: 393, csmaSlotTimeMs: 15, csmaDifsMs: 45 },
    };

    function fakeOwnModeManager(overrides: {
      getRadioConfig?: () => Promise<unknown>;
      setRadioConfig?: (patch: unknown) => Promise<unknown>;
      getDeviceInfo?: () => Promise<unknown>;
    } = {}) {
      return {
        sourceId: harness.sourceA,
        sourceType: 'reticulum',
        isConnected: () => true,
        getStatus: () => ({ sourceId: harness.sourceA, sourceName: harness.sourceA, sourceType: 'reticulum', connected: true }),
        getBridgeVersion: () => null,
        getRnsVersion: () => null,
        getRadioConfig: overrides.getRadioConfig ?? (async () => radioConfigReply),
        setRadioConfig: overrides.setRadioConfig ?? (async () => radioConfigReply),
        getDeviceInfo: overrides.getDeviceInfo ?? (async () => deviceInfoReply),
      };
    }

    // ── GET /radio-config ──────────────────────────────────────────────

    describe('GET /:id/reticulum/radio-config', () => {
      beforeEach(async () => {
        await harness.grant(harness.limited.id, 'configuration', 'read', harness.sourceA);
      });

      it('200s with the live radio config for a connected own-mode source', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/radio-config`);
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ frequency: 914_875_000, txPower: 17, radioState: true });
      });

      it('409s OWN_MODE_REQUIRED when no manager is registered (disconnected source)', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/radio-config`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('OWN_MODE_REQUIRED');
      });

      it('409s OWN_MODE_REQUIRED when a manager is registered but the bridge rejects the command (attach/tcp_peer mode)', async () => {
        mockGetManager.mockReturnValue(
          fakeOwnModeManager({
            getRadioConfig: async () => {
              throw new ReticulumBridgeError('OWN_MODE_REQUIRED' as FailureCode, 'source is not running in own mode');
            },
          }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/radio-config`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('OWN_MODE_REQUIRED');
      });

      it('502s with the bridge-typed code for a non-own-mode-required bridge failure (e.g. RNODE_COMMAND_FAILED)', async () => {
        mockGetManager.mockReturnValue(
          fakeOwnModeManager({
            getRadioConfig: async () => {
              throw new ReticulumBridgeError('RNODE_COMMAND_FAILED' as FailureCode, 'radio did not respond');
            },
          }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/radio-config`);
        expect(res.status).toBe(502);
        expect(res.body.code).toBe('RNODE_COMMAND_FAILED');
      });

      it('403s when the user holds no `configuration:read` grant', async () => {
        await harness.revokeAll(harness.limited.id);
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/radio-config`);
        expect(res.status).toBe(403);
      });

      it('403s for a source the user has no configuration:read grant on (real per-source access control)', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/radio-config`);
        expect(res.status).toBe(403);
      });
    });

    // ── PUT /radio-config ──────────────────────────────────────────────

    describe('PUT /:id/reticulum/radio-config', () => {
      beforeEach(async () => {
        await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
      });

      it('200s and forwards the validated patch for an authorised write', async () => {
        const setRadioConfig = vi.fn(async () => radioConfigReply);
        mockGetManager.mockReturnValue(fakeOwnModeManager({ setRadioConfig }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .put(`/api/sources/${harness.sourceA}/reticulum/radio-config`)
          .send({ frequency: 914_875_000, txPower: 17 });
        expect(res.status).toBe(200);
        expect(setRadioConfig).toHaveBeenCalledWith({ frequency: 914_875_000, txPower: 17 });
      });

      it('400s on an out-of-range field (frequency)', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${harness.sourceA}/reticulum/radio-config`).send({ frequency: 1 });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_RADIO_CONFIG');
      });

      it('400s on an invalid bandwidth (not one of the fixed LoRa bandwidths)', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${harness.sourceA}/reticulum/radio-config`).send({ bandwidth: 123 });
        expect(res.status).toBe(400);
      });

      it('400s on an empty body (no fields to set)', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${harness.sourceA}/reticulum/radio-config`).send({});
        expect(res.status).toBe(400);
      });

      it('409s OWN_MODE_REQUIRED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${harness.sourceA}/reticulum/radio-config`).send({ txPower: 17 });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('OWN_MODE_REQUIRED');
      });

      it('403s on read-only grant (write required)', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'configuration', 'read', harness.sourceA);
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${harness.sourceA}/reticulum/radio-config`).send({ txPower: 17 });
        expect(res.status).toBe(403);
      });

      it('403s for a source the user has no configuration:write grant on (real per-source access control)', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${harness.sourceB}/reticulum/radio-config`).send({ txPower: 17 });
        expect(res.status).toBe(403);
      });
    });

    // ── GET /device-info ────────────────────────────────────────────────

    describe('GET /:id/reticulum/device-info', () => {
      beforeEach(async () => {
        await harness.grant(harness.limited.id, 'configuration', 'read', harness.sourceA);
      });

      it('200s with the live device info for a connected own-mode source', async () => {
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/device-info`);
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({ firmwareVersion: '1.52', mcu: 30, platform: 128 });
      });

      it('409s OWN_MODE_REQUIRED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/device-info`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('OWN_MODE_REQUIRED');
      });

      it('403s when the user holds no `configuration:read` grant', async () => {
        await harness.revokeAll(harness.limited.id);
        mockGetManager.mockReturnValue(fakeOwnModeManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/device-info`);
        expect(res.status).toBe(403);
      });
    });
  });

  // ── Messages/propagation/identity (#3960 Phase 2 WP4) ───────────────────
  //
  // Resource: 'messages' (sourcey), distinct from the 'nodes' resource used
  // by the Phase 1a routes above — these tests seed their own messages:read
  // / messages:write grants rather than reusing the outer beforeEach's
  // nodes:read grant, and assert real per-source 403s the same way.

  /** Minimal stand-in for ReticulumManager covering only what WP4's routes touch. */
  function fakeMessageManager(overrides: Partial<{
    ownAddress: string | null;
    sendMessage: ReturnType<typeof vi.fn>;
    syncPropagation: ReturnType<typeof vi.fn>;
    setPropagationNode: ReturnType<typeof vi.fn>;
    setDisplayName: ReturnType<typeof vi.fn>;
    getIdentity: ReturnType<typeof vi.fn>;
  }> = {}) {
    return {
      sourceType: 'reticulum',
      isConnected: () => true,
      getOwnAddresses: () => (overrides.ownAddress ? [overrides.ownAddress] : []),
      sendMessage: overrides.sendMessage ?? vi.fn(),
      syncPropagation: overrides.syncPropagation ?? vi.fn().mockResolvedValue(undefined),
      setPropagationNode: overrides.setPropagationNode ?? vi.fn().mockResolvedValue(undefined),
      setDisplayName: overrides.setDisplayName ?? vi.fn().mockResolvedValue(undefined),
      getIdentity:
        overrides.getIdentity ?? vi.fn().mockResolvedValue({ destinationHash: 'aa'.repeat(16), displayName: 'Alice' }),
    };
  }

  describe('LXMF messages/propagation/identity', () => {
    beforeEach(async () => {
      await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
      // No messages:write grant, and no grant at all on sourceB — proves
      // read/write enforcement and per-source isolation below.
    });

    // ── GET /messages ──────────────────────────────────────────────────

    describe('GET /:id/reticulum/messages', () => {
      beforeEach(async () => {
        await harness.db.reticulum.upsertMessage(harness.sourceA, {
          id: `${harness.sourceA}_msg-a1`,
          fromHash: 'aa'.repeat(16),
          toHash: 'bb'.repeat(16),
          content: 'hi from A',
          timestamp: Date.now(),
          // 'sent' is an outbound-flavored state (OUTBOUND_MESSAGE_STATES in
          // reticulum.ts) — with no selfHash available (no manager
          // registered in this describe), listConversations infers the peer
          // as toHash for outbound-flavored rows, so the peer is 'bb'*16.
          state: 'sent',
        });
        await harness.db.reticulum.upsertMessage(harness.sourceB, {
          id: `${harness.sourceB}_msg-b1`,
          fromHash: 'cc'.repeat(16),
          toHash: 'dd'.repeat(16),
          content: 'hi from B',
          timestamp: Date.now(),
          state: 'delivered',
        });
      });

      it('lists conversations for the requested source only (data-layer isolation)', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/messages`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        const peers = res.body.data.map((c: { peerHash: string }) => c.peerHash);
        expect(peers).toContain('bb'.repeat(16));
        expect(peers).not.toContain('dd'.repeat(16));
      });

      it('serves persisted conversations even with no manager registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/messages`);
        expect(res.status).toBe(200);
        expect(res.body.data.length).toBeGreaterThan(0);
      });

      it('403s when the user holds no `messages:read` grant at all', async () => {
        await harness.revokeAll(harness.limited.id);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/messages`);
        expect(res.status).toBe(403);
      });

      it('403s for a source the user has no `messages:read` grant on (cross-source)', async () => {
        // limited holds messages:read on sourceA ONLY.
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/messages`);
        expect(res.status).toBe(403);
      });
    });

    // ── GET /messages/:peerHash ───────────────────────────────────────────

    describe('GET /:id/reticulum/messages/:peerHash', () => {
      const peerHash = 'ee'.repeat(16);

      beforeEach(async () => {
        await harness.db.reticulum.upsertMessage(harness.sourceA, {
          id: `${harness.sourceA}_msg-peer1`,
          fromHash: 'aa'.repeat(16),
          toHash: peerHash,
          content: 'hello peer',
          timestamp: Date.now(),
          state: 'delivered',
        });
      });

      it('returns the conversation for an authorised read', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/messages/${peerHash}`);
        expect(res.status).toBe(200);
        expect(res.body.data.length).toBe(1);
        expect(res.body.data[0].toHash).toBe(peerHash);
      });

      it('403s for a source the user has no grant on (cross-source)', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/messages/${peerHash}`);
        expect(res.status).toBe(403);
      });
    });

    // ── GET /threads/:threadHash ──────────────────────────────────────────

    describe('GET /:id/reticulum/threads/:threadHash', () => {
      it('403s for a source the user has no grant on (cross-source)', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/threads/${'ff'.repeat(16)}`);
        expect(res.status).toBe(403);
      });

      it('200s with an empty array for an authorised read of an unknown thread', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/threads/${'ff'.repeat(16)}`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual([]);
      });
    });

    // ── POST /messages ────────────────────────────────────────────────────

    describe('POST /:id/reticulum/messages', () => {
      beforeEach(async () => {
        // Outer describe already granted messages:read on sourceA; revoke
        // first since (user, resource, sourceId) is unique — write tests
        // need write only.
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      });

      it('sends via manager.sendMessage with the right args and returns the created row', async () => {
        const createdRow = {
          id: `${harness.sourceA}_abc123`,
          sourceId: harness.sourceA,
          fromHash: 'aa'.repeat(16),
          toHash: 'bb'.repeat(16),
          title: null,
          content: 'hello',
          timestamp: Date.now(),
          state: 'sent',
        };
        const sendMessage = vi.fn().mockResolvedValue(createdRow);
        mockGetManager.mockReturnValue(fakeMessageManager({ sendMessage }));

        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ to: 'bb'.repeat(16), content: 'hello', title: 'Hi', method: 'direct', replyToHash: 'cc'.repeat(16) });

        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(createdRow);
        expect(sendMessage).toHaveBeenCalledWith({
          to: 'bb'.repeat(16),
          content: 'hello',
          title: 'Hi',
          fields: undefined,
          method: 'direct',
          replyToHash: 'cc'.repeat(16),
        });
      });

      it('409s with SOURCE_NOT_CONNECTED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ to: 'bb'.repeat(16), content: 'hello' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
      });

      it('409s with RETICULUM_DESTINATION_UNKNOWN when the bridge has no path/identity (#6710)', async () => {
        const sendMessage = vi.fn().mockRejectedValue(
          new ReticulumBridgeError('LXMF_COMMAND_FAILED', `no known path/identity for destination ${'dd'.repeat(16)}`),
        );
        mockGetManager.mockReturnValue(fakeMessageManager({ sendMessage }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ to: 'dd'.repeat(16), content: 'hello' });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('RETICULUM_DESTINATION_UNKNOWN');
      });

      it('wires the shared messageLimiter on the route', () => {
        const layer = (reticulumRoutes as any).stack.find(
          (l: any) => l.route?.path === '/messages' && l.route.methods.post,
        );
        expect(layer).toBeTruthy();
        expect(layer.route.stack.map((l: any) => l.handle)).toContain(messageLimiter);
      });

      it('500s with RETICULUM_SEND_FAILED on any other LXMF command failure', async () => {
        const sendMessage = vi.fn().mockRejectedValue(
          new ReticulumBridgeError('LXMF_COMMAND_FAILED', 'LXMF router is not started'),
        );
        mockGetManager.mockReturnValue(fakeMessageManager({ sendMessage }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ to: 'dd'.repeat(16), content: 'hello' });
        expect(res.status).toBe(500);
        expect(res.body.code).toBe('RETICULUM_SEND_FAILED');
      });

      it('400s on a missing `to`', async () => {
        mockGetManager.mockReturnValue(fakeMessageManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ content: 'hello' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_TO');
      });

      it('400s on an invalid `method`', async () => {
        mockGetManager.mockReturnValue(fakeMessageManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ to: 'bb'.repeat(16), content: 'hello', method: 'carrier-pigeon' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('INVALID_METHOD');
      });

      it('403s on a read-only grant (write required)', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceA}/reticulum/messages`)
          .send({ to: 'bb'.repeat(16), content: 'hello' });
        expect(res.status).toBe(403);
      });

      it('403s for a source the user has no write grant on (cross-source)', async () => {
        // limited holds messages:write on sourceA ONLY.
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .post(`/api/sources/${harness.sourceB}/reticulum/messages`)
          .send({ to: 'bb'.repeat(16), content: 'hello' });
        expect(res.status).toBe(403);
      });
    });

    // ── POST /propagation/sync ────────────────────────────────────────────

    describe('POST /:id/reticulum/propagation/sync', () => {
      beforeEach(async () => {
        // Outer describe already granted messages:read on sourceA; revoke
        // first since (user, resource, sourceId) is unique — write tests
        // need write only.
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      });

      it('calls manager.syncPropagation and returns ok', async () => {
        const syncPropagation = vi.fn().mockResolvedValue(undefined);
        mockGetManager.mockReturnValue(fakeMessageManager({ syncPropagation }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/propagation/sync`);
        expect(res.status).toBe(200);
        expect(res.body.success).toBe(true);
        expect(syncPropagation).toHaveBeenCalledTimes(1);
      });

      it('409s with SOURCE_NOT_CONNECTED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/propagation/sync`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
      });

      it('403s on a read-only grant (write required)', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'read', harness.sourceA);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${harness.sourceA}/reticulum/propagation/sync`);
        expect(res.status).toBe(403);
      });
    });

    // ── PUT /propagation/node ─────────────────────────────────────────────

    describe('PUT /:id/reticulum/propagation/node', () => {
      beforeEach(async () => {
        // Outer describe already granted messages:read on sourceA; revoke
        // first since (user, resource, sourceId) is unique — write tests
        // need write only.
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'write', harness.sourceA);
      });

      it('calls manager.setPropagationNode with the given destHash', async () => {
        const setPropagationNode = vi.fn().mockResolvedValue(undefined);
        mockGetManager.mockReturnValue(fakeMessageManager({ setPropagationNode }));
        const agent = await harness.loginAs(harness.limited);
        const destHash = 'ab'.repeat(16);
        const res = await agent
          .put(`/api/sources/${harness.sourceA}/reticulum/propagation/node`)
          .send({ destHash });
        expect(res.status).toBe(200);
        expect(setPropagationNode).toHaveBeenCalledWith(destHash);
      });

      it('400s when destHash is null (clearing is unsupported)', async () => {
        mockGetManager.mockReturnValue(fakeMessageManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .put(`/api/sources/${harness.sourceA}/reticulum/propagation/node`)
          .send({ destHash: null });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('PROPAGATION_NODE_CLEAR_UNSUPPORTED');
      });

      it('409s with SOURCE_NOT_CONNECTED when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent
          .put(`/api/sources/${harness.sourceA}/reticulum/propagation/node`)
          .send({ destHash: 'ab'.repeat(16) });
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
      });
    });

    // ── GET /identity ──────────────────────────────────────────────────────

    describe('GET /:id/reticulum/identity', () => {
      it('returns only destinationHash + displayName — never a private key', async () => {
        const identity = { destinationHash: 'aa'.repeat(16), displayName: 'Alice' };
        mockGetManager.mockReturnValue(fakeMessageManager({ getIdentity: vi.fn().mockResolvedValue(identity) }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/identity`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual(identity);
        expect(Object.keys(res.body.data).sort()).toEqual(['destinationHash', 'displayName']);
        const serialized = JSON.stringify(res.body);
        expect(serialized.toLowerCase()).not.toContain('privatekey');
        expect(serialized.toLowerCase()).not.toContain('identityhash');
      });

      it('degrades gracefully (nulls) rather than erroring when no manager is registered', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceA}/reticulum/identity`);
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ destinationHash: null, displayName: null });
      });

      it('403s for a source the user has no `messages:read` grant on (cross-source)', async () => {
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${harness.sourceB}/reticulum/identity`);
        expect(res.status).toBe(403);
      });
    });
  });

  // ── LXMF identity settings (#6011) ─────────────────────────────────────

  describe('LXMF display name / Announce now / periodic announce (#6011)', () => {
    const RNS = 'rt-rns-6011';

    function fakeAnnounceManager(overrides: Partial<{
      connected: boolean;
      setDisplayName: ReturnType<typeof vi.fn>;
      setAnnounceInterval: ReturnType<typeof vi.fn>;
      announceNow: ReturnType<typeof vi.fn>;
    }> = {}) {
      return {
        sourceType: 'reticulum',
        isConnected: () => overrides.connected ?? true,
        getOwnAddresses: () => ['ab'.repeat(16)],
        setDisplayName: overrides.setDisplayName ?? vi.fn().mockResolvedValue(true),
        setAnnounceInterval: overrides.setAnnounceInterval ?? vi.fn().mockResolvedValue(undefined),
        announceNow: overrides.announceNow ?? vi.fn().mockResolvedValue({ announced: true, announcedAt: 1_700_000_000_000 }),
        getAnnounceState: vi.fn().mockResolvedValue({
          lastAnnounceAt: 1_700_000_000_000,
          cooldownRemainingSeconds: 42,
          nextPeriodicAnnounceAt: null,
          announceIntervalHours: 0,
        }),
      };
    }

    async function storedConfig(): Promise<Record<string, unknown>> {
      const src = await harness.db.sources.getSource(RNS);
      return (src?.config ?? {}) as Record<string, unknown>;
    }

    beforeEach(async () => {
      await harness.db.sources.deleteSource(RNS).catch(() => {});
      await harness.db.sources.createSource({
        id: RNS,
        name: 'RNS 6011',
        type: 'reticulum',
        config: { mode: 'attach', configDir: '/rns' },
        enabled: true,
      });
      await harness.revokeAll(harness.limited.id);
      await harness.grant(harness.limited.id, 'configuration', 'write', RNS);
    });

    afterEach(async () => {
      await harness.db.settings.deleteSourceSettings(RNS).catch(() => {});
      await harness.db.sources.deleteSource(RNS).catch(() => {});
    });

    describe('PUT /display-name', () => {
      it('saves the trimmed name to the source config and applies it live when connected', async () => {
        const setDisplayName = vi.fn().mockResolvedValue(true);
        mockGetManager.mockReturnValue(fakeAnnounceManager({ setDisplayName }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name: '  Base Camp  ' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ displayName: 'Base Camp', applied: true });
        expect(setDisplayName).toHaveBeenCalledWith('Base Camp');
        expect((await storedConfig()).displayName).toBe('Base Camp');
        // The rest of the config is untouched.
        expect((await storedConfig()).configDir).toBe('/rns');
      });

      it('saves the name while disconnected (no manager registered) without error', async () => {
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name: 'Offline Name' });
        expect(res.status).toBe(200);
        expect(res.body.data).toEqual({ displayName: 'Offline Name', applied: false });
        expect((await storedConfig()).displayName).toBe('Offline Name');
      });

      it('never announces when the name is saved', async () => {
        const mgr = fakeAnnounceManager();
        mockGetManager.mockReturnValue(mgr);
        const agent = await harness.loginAs(harness.limited);
        await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name: 'Quiet' });
        expect(mgr.announceNow).not.toHaveBeenCalled();
      });

      it('an empty name clears it (anonymous) and removes the key', async () => {
        await harness.db.sources.updateSource(RNS, { config: { mode: 'attach', configDir: '/rns', displayName: 'Old' } });
        const setDisplayName = vi.fn().mockResolvedValue(true);
        mockGetManager.mockReturnValue(fakeAnnounceManager({ setDisplayName }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name: '   ' });
        expect(res.status).toBe(200);
        expect(res.body.data.displayName).toBeNull();
        expect(setDisplayName).toHaveBeenCalledWith(null);
        expect('displayName' in (await storedConfig())).toBe(false);
      });

      it('400s on a name over 64 characters, on a non-string, and on control characters', async () => {
        mockGetManager.mockReturnValue(fakeAnnounceManager());
        const agent = await harness.loginAs(harness.limited);
        for (const name of ['x'.repeat(65), 42, 'two\nlines']) {
          const res = await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name });
          expect(res.status).toBe(400);
          expect(res.body.code).toBe('INVALID_NAME');
        }
        expect('displayName' in (await storedConfig())).toBe(false);
      });

      it('requires configuration:write: messages:write alone is rejected', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'write', RNS);
        mockGetManager.mockReturnValue(fakeAnnounceManager());
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name: 'Nope' });
        expect(res.status).toBe(403);
        expect('displayName' in (await storedConfig())).toBe(false);
      });

      it('a configuration:write grant on another source does not authorize this one', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'configuration', 'write', harness.sourceA);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/display-name`).send({ name: 'Nope' });
        expect(res.status).toBe(403);
      });

      it('400s on a source that is not Reticulum', async () => {
        const agent = await harness.loginAs(harness.admin);
        const res = await agent.put(`/api/sources/${harness.sourceA}/reticulum/display-name`).send({ name: 'X' });
        expect(res.status).toBe(400);
        expect(res.body.code).toBe('NOT_A_RETICULUM_SOURCE');
      });
    });

    describe('POST /announce', () => {
      it('announces through the manager and returns the time', async () => {
        const mgr = fakeAnnounceManager();
        mockGetManager.mockReturnValue(mgr);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${RNS}/reticulum/announce`);
        expect(res.status).toBe(200);
        expect(res.body).toEqual({ success: true, data: { announcedAt: 1_700_000_000_000 } });
        expect(mgr.announceNow).toHaveBeenCalledTimes(1);
      });

      it('429s with retryAfterSeconds (body and Retry-After header) inside the cooldown', async () => {
        mockGetManager.mockReturnValue(
          fakeAnnounceManager({ announceNow: vi.fn().mockResolvedValue({ announced: false, retryAfterSeconds: 37 }) }),
        );
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${RNS}/reticulum/announce`);
        expect(res.status).toBe(429);
        expect(res.body.success).toBe(false);
        expect(res.body.code).toBe('ANNOUNCE_COOLDOWN');
        expect(res.body.retryAfterSeconds).toBe(37);
        expect(res.headers['retry-after']).toBe('37');
      });

      it('409s while disconnected', async () => {
        mockGetManager.mockReturnValue(fakeAnnounceManager({ connected: false }));
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${RNS}/reticulum/announce`);
        expect(res.status).toBe(409);
        expect(res.body.code).toBe('SOURCE_NOT_CONNECTED');
      });

      it('requires configuration:write: messages:write alone is rejected', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'write', RNS);
        const mgr = fakeAnnounceManager();
        mockGetManager.mockReturnValue(mgr);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.post(`/api/sources/${RNS}/reticulum/announce`);
        expect(res.status).toBe(403);
        expect(mgr.announceNow).not.toHaveBeenCalled();
      });
    });

    describe('PUT /announce-interval', () => {
      it('saves the interval and re-arms the manager', async () => {
        const mgr = fakeAnnounceManager();
        mockGetManager.mockReturnValue(mgr);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/announce-interval`).send({ hours: 6 });
        expect(res.status).toBe(200);
        expect((await storedConfig()).announceIntervalHours).toBe(6);
        expect(mgr.setAnnounceInterval).toHaveBeenCalledWith(6);
        expect(mgr.announceNow).not.toHaveBeenCalled();
      });

      it('0 turns it off and removes the key', async () => {
        await harness.db.sources.updateSource(RNS, { config: { mode: 'attach', configDir: '/rns', announceIntervalHours: 3 } });
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/announce-interval`).send({ hours: 0 });
        expect(res.status).toBe(200);
        expect('announceIntervalHours' in (await storedConfig())).toBe(false);
      });

      it('400s outside 1-24 hours or on a fraction', async () => {
        const agent = await harness.loginAs(harness.limited);
        for (const hours of [25, -1, 0.5, '6', null]) {
          const res = await agent.put(`/api/sources/${RNS}/reticulum/announce-interval`).send({ hours });
          expect(res.status).toBe(400);
          expect(res.body.code).toBe('INVALID_ANNOUNCE_INTERVAL');
        }
      });

      it('requires configuration:write: messages:write alone is rejected', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'write', RNS);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.put(`/api/sources/${RNS}/reticulum/announce-interval`).send({ hours: 6 });
        expect(res.status).toBe(403);
      });
    });

    describe('GET /announce-settings', () => {
      it('returns the saved settings and the manager announce state', async () => {
        await harness.db.sources.updateSource(RNS, {
          config: { mode: 'attach', configDir: '/rns', displayName: 'Base Camp', announceIntervalHours: 6 },
        });
        mockGetManager.mockReturnValue(fakeAnnounceManager());
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'configuration', 'read', RNS);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${RNS}/reticulum/announce-settings`);
        expect(res.status).toBe(200);
        expect(res.body.data).toMatchObject({
          connected: true,
          destinationHash: 'ab'.repeat(16),
          displayName: 'Base Camp',
          announceIntervalHours: 6,
          maxDisplayNameLength: 64,
          cooldownSeconds: 60,
          cooldownRemainingSeconds: 42,
          lastAnnounceAt: 1_700_000_000_000,
        });
      });

      it('reads the persisted last-announce time when disconnected', async () => {
        const recent = Date.now() - 10_000;
        await harness.db.settings.setSourceSetting(RNS, 'reticulumLastAnnounceAt', String(recent));
        mockGetManager.mockReturnValue(undefined);
        const agent = await harness.loginAs(harness.admin);
        const res = await agent.get(`/api/sources/${RNS}/reticulum/announce-settings`);
        expect(res.status).toBe(200);
        expect(res.body.data.connected).toBe(false);
        expect(res.body.data.destinationHash).toBeNull();
        expect(res.body.data.lastAnnounceAt).toBe(recent);
        expect(res.body.data.cooldownRemainingSeconds).toBeGreaterThan(45);
        expect(res.body.data.cooldownRemainingSeconds).toBeLessThanOrEqual(50);
      });

      it('403s without configuration:read on the source', async () => {
        await harness.revokeAll(harness.limited.id);
        await harness.grant(harness.limited.id, 'messages', 'read', RNS);
        const agent = await harness.loginAs(harness.limited);
        const res = await agent.get(`/api/sources/${RNS}/reticulum/announce-settings`);
        expect(res.status).toBe(403);
      });
    });
  });
});
