/**
 * getMeshCoreContacts(): names the relays behind `{{ trigger.routeNames }}`
 * (#6937). An MQTT ingest source has no contact table, so its stored nodes are
 * used, and only that source's.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRouteTestApp, type RouteTestHarness } from '../../test-helpers/routeTestApp.js';
import { createMeshNodeDataProvider } from './meshNodeData.js';

const KEY = 'a3'.padEnd(64, '0');

describe('getMeshCoreContacts (#6937)', () => {
  let h: RouteTestHarness;
  const provider = createMeshNodeDataProvider();

  beforeEach(async () => { h = await createRouteTestApp({ mount: () => {} }); });
  afterEach(async () => {
    await h.db.meshcore.deleteNode(KEY, h.sourceA);
    await h.cleanup();
  });

  it('reads the stored nodes of a source with no companion manager, scoped to it', async () => {
    await h.db.meshcore.upsertNode({ publicKey: KEY, name: 'Hilltop', advType: 2 }, h.sourceA);
    expect(await provider.getMeshCoreContacts!(h.sourceA)).toMatchObject([{ publicKey: KEY, name: 'Hilltop', advType: 2 }]);
    expect(await provider.getMeshCoreContacts!(h.sourceB)).toEqual([]);
    expect(await provider.getMeshCoreContacts!(null)).toEqual([]);
  });
});
