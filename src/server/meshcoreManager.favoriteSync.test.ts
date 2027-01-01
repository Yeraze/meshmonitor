/**
 * Tests for MeshCore favourite ↔ device synchronisation (#4838/#4840 follow-up).
 *
 * MeshMonitor's ⭐ used to be a local-only `meshcore_nodes.isFavorite` column
 * that never touched the device, so a favourited contact was NOT protected from
 * the companion firmware's contact-table eviction (the firmware only skips
 * contacts whose `ContactInfo.flags` bit 0 is set). These tests cover the sync
 * that now writes that firmware favourite bit:
 *
 * - `setNodeFavorite` persists the local column AND pushes the firmware bit
 *   (companion + connected only, best-effort).
 * - `reconcileDeviceFavorites` mirrors device→app (additive) and re-asserts
 *   app→device (self-healing) so app favourites survive eviction/re-add.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const getNodesBySource = vi.fn();
const getNodeByPublicKeyAndSource = vi.fn();
const dbSetNodeFavorite = vi.fn();
vi.mock('../services/database.js', () => ({
  default: {
    meshcore: {
      getNodesBySource: (...args: unknown[]) => getNodesBySource(...args),
      // Needs its `this`, like the real repository method.
      tables: {},
      getNodeByPublicKeyAndSource(this: { tables: object }, ...args: unknown[]) {
        if (!this.tables) throw new Error('no tables');
        return getNodeByPublicKeyAndSource(...args);
      },
      setNodeFavorite: (...args: unknown[]) => dbSetNodeFavorite(...args),
    },
  },
}));

vi.mock('./services/dataEventEmitter.js', () => ({
  dataEventEmitter: {
    emitMeshCoreContactUpdated: vi.fn(),
    emitMeshCoreMessage: vi.fn(),
    emitMeshCoreSelfInfoUpdated: vi.fn(),
    emitMeshCoreStatusUpdated: vi.fn(),
  },
}));

import { MeshCoreManager, MeshCoreDeviceType, type MeshCoreContact } from './meshcoreManager.js';
import { logger } from '../utils/logger.js';

type Private = {
  deviceType: MeshCoreDeviceType;
  connected: boolean;
  localNode: { publicKey: string; manualAddContacts?: number } | null;
  contacts: Map<string, MeshCoreContact>;
  sendBridgeCommand: (cmd: string, params: Record<string, unknown>) => Promise<unknown>;
  reconcileDeviceFavorites(): Promise<void>;
};

const asPrivate = (m: MeshCoreManager) => m as unknown as Private;

const makeCompanion = (connected = true) => {
  const m = new MeshCoreManager('src-a');
  const p = asPrivate(m);
  p.deviceType = MeshCoreDeviceType.COMPANION;
  p.connected = connected;
  const bridge = vi.fn().mockResolvedValue({ success: true, data: { favorite: true } });
  p.sendBridgeCommand = bridge as unknown as Private['sendBridgeCommand'];
  return { m, p, bridge };
};

const dbNode = (publicKey: string, isFavorite: boolean, isLocalNode = false) => ({
  publicKey,
  name: 'N',
  advType: MeshCoreDeviceType.REPEATER,
  isLocalNode,
  isFavorite,
});

const KEY_A = 'a1'.repeat(32);
const KEY_B = 'b2'.repeat(32);
const KEY_SELF = '18'.repeat(32);

describe('MeshCoreManager favourite ↔ device sync', () => {
  beforeEach(() => {
    getNodesBySource.mockReset();
    getNodeByPublicKeyAndSource.mockReset();
    getNodeByPublicKeyAndSource.mockResolvedValue(null);
    dbSetNodeFavorite.mockReset();
    dbSetNodeFavorite.mockResolvedValue(undefined);
    getNodesBySource.mockResolvedValue([]);
  });

  describe('setNodeFavorite', () => {
    it('persists the local column and pushes the firmware bit (companion, connected)', async () => {
      const { m, bridge } = makeCompanion(true);
      await m.setNodeFavorite(KEY_A, true);

      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_A, true);
      expect(bridge).toHaveBeenCalledWith('set_contact_favorite', { public_key: KEY_A, favorite: true });
    });

    it('un-favourite pushes favorite:false to the device', async () => {
      const { m, bridge } = makeCompanion(true);
      await m.setNodeFavorite(KEY_A, false);

      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_A, false);
      expect(bridge).toHaveBeenCalledWith('set_contact_favorite', { public_key: KEY_A, favorite: false });
    });

    it('persists locally but does NOT push when disconnected', async () => {
      const { m, bridge } = makeCompanion(false);
      await m.setNodeFavorite(KEY_A, true);

      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_A, true);
      expect(bridge).not.toHaveBeenCalled();
    });

    it('persists locally but does NOT push for a repeater source', async () => {
      const { m, p, bridge } = makeCompanion(true);
      p.deviceType = MeshCoreDeviceType.REPEATER;
      await m.setNodeFavorite(KEY_A, true);

      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_A, true);
      expect(bridge).not.toHaveBeenCalled();
    });

    it('keeps the local star even when the device push fails', async () => {
      const { m, p } = makeCompanion(true);
      p.sendBridgeCommand = vi.fn().mockResolvedValue({ success: false, error: 'Favorite target not in device contact list' }) as unknown as Private['sendBridgeCommand'];
      await expect(m.setNodeFavorite(KEY_A, true)).resolves.toBeUndefined();
      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_A, true);
    });

    it('persists locally but skips pushing to the device for the local node itself', async () => {
      const { m, p, bridge } = makeCompanion(true);
      p.localNode = { publicKey: KEY_SELF };
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        await m.setNodeFavorite(KEY_SELF.toUpperCase(), true);

        expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_SELF.toUpperCase(), true);
        expect(bridge).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('skips pushing when localNode is null if persisted row is marked isLocalNode', async () => {
      const { m, p, bridge } = makeCompanion(true);
      p.localNode = null;
      getNodeByPublicKeyAndSource.mockImplementation((pk: string) =>
        Promise.resolve(pk === KEY_SELF ? dbNode(KEY_SELF, true, true) : null),
      );
      await m.setNodeFavorite(KEY_SELF.toUpperCase(), true);

      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_SELF.toUpperCase(), true);
      expect(bridge).not.toHaveBeenCalled();
    });

    it('updates the in-memory deviceFavorite mirror when called with uppercase hex', async () => {
      const { m, p } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: true });

      await m.setNodeFavorite(KEY_A.toUpperCase(), false);

      expect(p.contacts.get(KEY_A)!.deviceFavorite).toBe(false);
    });
  });

  describe('reconcileDeviceFavorites', () => {
    it('mirrors a device-side favourite into the local column (additive)', async () => {
      const { p, bridge } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: true });
      getNodesBySource.mockResolvedValue([dbNode(KEY_A, false)]);

      await p.reconcileDeviceFavorites();

      expect(dbSetNodeFavorite).toHaveBeenCalledWith('src-a', KEY_A, true);
      // Device already holds the bit — no redundant push.
      expect(bridge).not.toHaveBeenCalled();
    });

    it('re-asserts app favourites the device is missing in a single batch (self-healing)', async () => {
      const { p, bridge } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: false });
      p.contacts.set(KEY_B, { publicKey: KEY_B, deviceFavorite: false });
      getNodesBySource.mockResolvedValue([dbNode(KEY_A, true), dbNode(KEY_B, true)]);

      await p.reconcileDeviceFavorites();

      // One batched device read+write for both, not one round-trip per contact.
      expect(bridge).toHaveBeenCalledTimes(1);
      expect(bridge).toHaveBeenCalledWith('set_contacts_favorite', {
        favorites: [
          { public_key: KEY_A, favorite: true },
          { public_key: KEY_B, favorite: true },
        ],
      });
      // App favourites are already persisted — reconcile must not rewrite the column here.
      expect(dbSetNodeFavorite).not.toHaveBeenCalled();
    });

    it('does not mark the in-memory mirror for contacts the batch reported missing', async () => {
      const { p } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: false });
      p.contacts.set(KEY_B, { publicKey: KEY_B, deviceFavorite: false });
      getNodesBySource.mockResolvedValue([dbNode(KEY_A, true), dbNode(KEY_B, true)]);
      // KEY_B was evicted in the race — the device didn't set it.
      p.sendBridgeCommand = vi.fn().mockResolvedValue({
        success: true,
        data: { updated: 1, missing: [KEY_B] },
      }) as unknown as Private['sendBridgeCommand'];

      await p.reconcileDeviceFavorites();

      expect(p.contacts.get(KEY_A)!.deviceFavorite).toBe(true);
      // Left false so the next reconcile retries it instead of assuming it synced.
      expect(p.contacts.get(KEY_B)!.deviceFavorite).toBe(false);
    });

    it('does nothing when device and app agree', async () => {
      const { p, bridge } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: true });
      p.contacts.set(KEY_B, { publicKey: KEY_B, deviceFavorite: false });
      getNodesBySource.mockResolvedValue([dbNode(KEY_A, true), dbNode(KEY_B, false)]);

      await p.reconcileDeviceFavorites();

      expect(bridge).not.toHaveBeenCalled();
      expect(dbSetNodeFavorite).not.toHaveBeenCalled();
    });

    it('warns (and does not push) for a local favourite absent from the device table', async () => {
      const { p, bridge } = makeCompanion(true);
      // KEY_A is favourited locally but NOT in this.contacts (evicted, not re-adverted).
      getNodesBySource.mockResolvedValue([dbNode(KEY_A, true)]);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        await p.reconcileDeviceFavorites();

        expect(bridge).not.toHaveBeenCalled();
        expect(dbSetNodeFavorite).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('not in the device contact table'));
      } finally {
        warn.mockRestore();
      }
    });

    it('does not warn or push when the only missing local favourite is the local node itself (by publicKey or isLocalNode)', async () => {
      const { p, bridge } = makeCompanion(true);
      p.localNode = { publicKey: KEY_SELF, manualAddContacts: 1 };
      // Even if a self entry appears in `this.contacts`, it must be skipped.
      p.contacts.set(KEY_SELF, { publicKey: KEY_SELF, deviceFavorite: false, onDevice: true });
      getNodesBySource.mockResolvedValue([
        dbNode(KEY_SELF.toUpperCase(), true, false),
        dbNode(KEY_B, true, true),
      ]);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        await p.reconcileDeviceFavorites();

        expect(bridge).not.toHaveBeenCalled();
        expect(dbSetNodeFavorite).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('counts only non-local missing favourites when localNode is null and a local node is starred alongside a real missing favourite', async () => {
      const { p, bridge } = makeCompanion(true);
      p.localNode = null;
      getNodesBySource.mockResolvedValue([
        dbNode(KEY_SELF, true, true),
        dbNode(KEY_A, true, false),
      ]);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        await p.reconcileDeviceFavorites();

        expect(bridge).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 locally-favourited node(s) not in the device contact table'));
      } finally {
        warn.mockRestore();
      }
    });

    it('matches mixed-case DB favourites without clobbering true across duplicate case-variant rows', async () => {
      const { p, bridge } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: false, onDevice: true });
      getNodesBySource.mockResolvedValue([
        dbNode(KEY_A.toLowerCase(), true),
        dbNode(KEY_A.toUpperCase(), false),
      ]);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        await p.reconcileDeviceFavorites();

        expect(bridge).toHaveBeenCalledTimes(1);
        expect(bridge).toHaveBeenCalledWith('set_contacts_favorite', {
          favorites: [{ public_key: KEY_A, favorite: true }],
        });
        expect(dbSetNodeFavorite).not.toHaveBeenCalled();
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
      }
    });

    it('skips off-device contacts for both re-assertion and stale deviceFavorite mirroring, and warns for missing app favourites', async () => {
      const { p, bridge } = makeCompanion(true);
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: false, onDevice: false });
      // Evicted contact still carrying stale deviceFavorite=true must not mirror back to DB.
      p.contacts.set(KEY_B, { publicKey: KEY_B, deviceFavorite: true, onDevice: false });
      getNodesBySource.mockResolvedValue([
        dbNode(KEY_A, true),
        dbNode(KEY_B, false),
      ]);
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
      try {
        await p.reconcileDeviceFavorites();

        expect(bridge).not.toHaveBeenCalled();
        expect(dbSetNodeFavorite).not.toHaveBeenCalled();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 locally-favourited node(s) not in the device contact table'));
      } finally {
        warn.mockRestore();
      }
    });

    it('is a no-op for repeater sources', async () => {
      const { p, bridge } = makeCompanion(true);
      p.deviceType = MeshCoreDeviceType.REPEATER;
      p.contacts.set(KEY_A, { publicKey: KEY_A, deviceFavorite: true });

      await p.reconcileDeviceFavorites();

      expect(getNodesBySource).not.toHaveBeenCalled();
      expect(bridge).not.toHaveBeenCalled();
      expect(dbSetNodeFavorite).not.toHaveBeenCalled();
    });
  });
});
