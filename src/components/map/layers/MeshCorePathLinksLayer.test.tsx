/**
 * @vitest-environment jsdom
 *
 * MeshCore path segments (passive, from received relay paths): only segments
 * with both ends on the map are drawn, in the path class, scaled by count,
 * with a "Times heard: N" tooltip. Plus the pure merge/style helpers.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MeshCorePathLinksLayer } from './MeshCorePathLinksLayer';
import { mergeMeshCorePathLinks, meshcorePathLinkStyle, formatPathLinkAge } from '../../../utils/meshcorePathLinks';

vi.mock('react-leaflet', () => ({
  Polyline: (props: { positions: unknown; pathOptions?: { weight?: number; opacity?: number }; className?: string; children?: ReactNode }) => (
    <div
      data-testid="polyline"
      data-classname={props.className ?? ''}
      data-weight={props.pathOptions?.weight}
      data-positions={JSON.stringify(props.positions)}
    >
      {props.children}
    </div>
  ),
  Marker: () => null,
  Tooltip: ({ children }: { children?: ReactNode }) => <div data-testid="tooltip">{children}</div>,
}));

vi.mock('react-i18next', async () => (await import('../../../test/mockI18n')).createReactI18nextMock());

const KA = 'aa'.repeat(32);
const KB = 'bb'.repeat(32);
const KC = 'cc'.repeat(32);

describe('MeshCorePathLinksLayer', () => {
  it('draws segments whose both ends are positioned, with a heard tooltip', () => {
    const now = Date.now();
    render(
      <MeshCorePathLinksLayer
        links={[
          { nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 12, firstSeenAt: now - 10_000, lastSeenAt: now - 120_000 },
          { nodeAPublicKey: KA, nodeBPublicKey: KC, observations: 1, firstSeenAt: now, lastSeenAt: now },
        ]}
        positionByKey={new Map<string, [number, number]>([[KA, [1, 2]], [KB, [3, 4]]])}
        nameByKey={new Map([[KA, 'Alpha']])}
      />,
    );
    // The visible line plus its invisible hit line.
    const lines = screen.getAllByTestId('polyline');
    expect(lines).toHaveLength(2);
    expect(lines[0].getAttribute('data-classname')).not.toBe('');
    expect(JSON.parse(lines[0].getAttribute('data-positions')!)).toEqual([[1, 2], [3, 4]]);
    expect(screen.getByTestId('tooltip').textContent).toBe(`Alpha – ${KB.substring(0, 8)}: Times heard: 12, last 2 min ago`);
  });
});

describe('meshcorePathLinks helpers', () => {
  it('merges the same pair from several sources', () => {
    const out = mergeMeshCorePathLinks([
      { nodeAPublicKey: KB, nodeBPublicKey: KA, observations: 2, firstSeenAt: 5, lastSeenAt: 10 },
      { nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 3, firstSeenAt: 1, lastSeenAt: 20 },
    ]);
    expect(out).toEqual([{ nodeAPublicKey: KA, nodeBPublicKey: KB, observations: 5, firstSeenAt: 1, lastSeenAt: 20 }]);
  });

  it('scales weight with observations and formats ages', () => {
    expect(meshcorePathLinkStyle(100).weight).toBeGreaterThan(meshcorePathLinkStyle(1).weight);
    expect(meshcorePathLinkStyle(1000).weight).toBe(meshcorePathLinkStyle(100).weight);
    expect(formatPathLinkAge(0, 30_000)).toBe('30 s');
    expect(formatPathLinkAge(0, 3 * 86_400_000)).toBe('3 d');
  });
});
