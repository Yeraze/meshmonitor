/**
 * @vitest-environment jsdom
 *
 * For a signed-out viewer of a public instance the server caps position
 * precision, so Classic spreads nodes of unknown precision as if they had the
 * public cell (viewerPrecisionBits) and never treats an override as exact. The
 * device map does the same; a signed-in viewer keeps the stored precision.
 */
import { useEffect } from 'react';
import { describe, it, expect } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { ToastProvider } from '../../../components/ToastContainer';
import { MapProvider, useMapContext } from '../../../contexts/MapContext';
import type { DeviceInfo } from '../../../types/device';
import { athensFixture, SOURCE_IDS } from '../../__fixtures__/athens';
import ChatProviders from '../../chat/ChatProviders';
import { renderWorkspace } from '../../test/renderWorkspace';
import { useDeviceMap } from '../useDeviceMap';

const g2 = athensFixture.sources.find((s) => s.id === SOURCE_IDS.g2)!;
const at = (nodeNum: number, latitude: number, longitude: number): DeviceInfo => ({
  nodeNum,
  user: { id: `!${nodeNum.toString(16)}`, longName: `Node ${nodeNum}`, shortName: 'N', hwModel: 43 },
  lastHeard: Math.floor(Date.now() / 1000) - 60,
  position: { latitude, longitude },
  positionPrecisionBits: undefined,
});
// Two nodes a few metres apart, in one public (14-bit) cell, with no reported precision.
const nodes = [at(0xb0000001, 38.0742, 23.8113), at(0xb0000002, 38.0743, 23.8114)];

function Probe() {
  const { setShowAccuracyRegions } = useMapContext();
  useEffect(() => setShowAccuracyRegions(true), [setShowAccuracyRegions]);
  const { nodePositions, accuracyRegions } = useDeviceMap({ processedNodes: nodes, onLinkClick: () => {} });
  return (
    <>
      <output data-testid="positions">{JSON.stringify(nodes.map((n) => nodePositions.get(n.nodeNum)))}</output>
      <output data-testid="regions">{accuracyRegions.length}</output>
    </>
  );
}

const read = { read: true, write: false };
function render(anonymous: boolean) {
  return renderWorkspace(
    <ToastProvider>
      <ChatProviders sourceId={g2.id} source={g2} classicTab="nodes">
        <MapProvider>
          <Probe />
        </MapProvider>
      </ChatProviders>
    </ToastProvider>,
    {
      route: `/source/${g2.id}/map`,
      publicInstance: {},
      ...(anonymous && {
        anonymous: true,
        permissions: { bySource: { [g2.id]: { nodes: read, channel_0: { ...read, viewOnMap: true } } } },
      }),
    },
  );
}

const positions = async () => JSON.parse((await screen.findByTestId('positions')).textContent!) as Array<[number, number]>;
const raw = nodes.map((n) => [n.position!.latitude, n.position!.longitude]);

describe('map spread for signed-out viewers', () => {
  it('signed-out viewer: nodes with unknown precision are spread like Classic', async () => {
    render(true);
    expect(await positions()).not.toEqual(raw);
  });

  it('signed-in viewer on a public instance: unknown precision is not spread', async () => {
    render(false);
    expect(await positions()).toEqual(raw);
  });

  it('signed-out viewer: nodes with unknown precision get the public accuracy cell, like Classic', async () => {
    render(true);
    await waitFor(() => expect(screen.getByTestId('regions')).toHaveTextContent('2'));
  });

  it('signed-in viewer on a public instance: unknown precision draws no accuracy cell', async () => {
    render(false);
    await positions();
    expect(screen.getByTestId('regions')).toHaveTextContent('0');
  });
});
