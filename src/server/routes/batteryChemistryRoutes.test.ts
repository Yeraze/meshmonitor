/**
 * /api/battery-chemistry (#6600) on the real-middleware harness: the global
 * table is read back only for nodes the requester can see, and writes need
 * settings:write.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import batteryChemistryRoutes from './batteryChemistryRoutes.js';
import { createRouteTestApp, type RouteTestHarness } from '../test-helpers/routeTestApp.js';

const MT_A = '!aaaa0001';
const MC_B = 'bb'.repeat(32);

describe('/battery-chemistry', () => {
  let harness: RouteTestHarness;

  beforeEach(async () => {
    harness = await createRouteTestApp({ mount: (app) => app.use('/battery-chemistry', batteryChemistryRoutes) });
    await harness.db.nodes.upsertNode(
      { nodeNum: 0xaaaa0001, nodeId: MT_A, longName: 'A', shortName: 'A', lastHeard: Math.floor(Date.now() / 1000) } as any,
      harness.sourceA,
    );
    await harness.db.meshcore.upsertNode({ publicKey: MC_B, name: 'B' }, harness.sourceB);
  });

  afterEach(async () => {
    await harness.db.batteryChemistryOverrides.clearAsync(MT_A);
    await harness.db.batteryChemistryOverrides.clearAsync(MC_B);
    harness.cleanup();
  });

  it('admin sets, reads back and clears a chemistry', async () => {
    const agent = await harness.loginAs(harness.admin);
    await agent.put(`/battery-chemistry/${MC_B.toUpperCase()}`).send({ chemistry: 'lifepo4' }).expect(200);
    await agent.put(`/battery-chemistry/${MT_A}`).send({ chemistry: 'lipo_hv' }).expect(200);
    let res = await agent.get('/battery-chemistry').expect(200);
    expect(res.body.data).toEqual({ [MC_B]: 'lifepo4', [MT_A]: 'lipo_hv' });

    await agent.put(`/battery-chemistry/${MC_B}`).send({ chemistry: null }).expect(200);
    res = await agent.get('/battery-chemistry').expect(200);
    expect(res.body.data).toEqual({ [MT_A]: 'lipo_hv' });
  });

  it('returns only nodes on sources the user can read', async () => {
    await harness.db.batteryChemistryOverrides.setAsync(MT_A, 'lipo');
    await harness.db.batteryChemistryOverrides.setAsync(MC_B, 'lifepo4');
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    const res = await agent.get('/battery-chemistry').expect(200);
    expect(res.body.data).toEqual({ [MT_A]: 'lipo' });
  });

  it('rejects writes without settings:write', async () => {
    await harness.grant(harness.limited.id, 'nodes', 'read', harness.sourceA);
    const agent = await harness.loginAs(harness.limited);
    await agent.put(`/battery-chemistry/${MT_A}`).send({ chemistry: 'lipo' }).expect(403);
  });

  it('validates the node id and chemistry', async () => {
    const agent = await harness.loginAs(harness.admin);
    const bad = await agent.put('/battery-chemistry/notanode').send({ chemistry: 'lipo' }).expect(400);
    expect(bad.body.code).toBe('INVALID_NODE_ID');
    const badChem = await agent.put(`/battery-chemistry/${MT_A}`).send({ chemistry: 'nicad' }).expect(400);
    expect(badChem.body.code).toBe('INVALID_BATTERY_CHEMISTRY');
  });
});
