/**
 * @vitest-environment jsdom
 *
 * Tests for the message route-detail modal: clicking a received message's
 * relay-hash chain opens this popup, which shows message details and expands
 * each relay hash to the matching repeater / room-server name (mirroring the
 * {ROUTE_NAMES} automation token — unknown hashes stay raw, collisions are
 * annotated as a best guess). When every hop resolves to a positioned
 * contact, a mini map traces the packet flow with labeled hop markers
 * (BaseMap/react-leaflet stubbed — mirrors the MeshCoreMap.test.tsx style).
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

vi.mock('../map/BaseMap', () => ({
  BaseMap: ({ children }: { children?: ReactNode }) => <div data-testid="base-map">{children}</div>,
}));

vi.mock('react-leaflet', () => ({
  CircleMarker: ({ children }: { children?: ReactNode }) => <div data-testid="flow-marker">{children}</div>,
  Polyline: () => <div data-testid="flow-line" />,
  Tooltip: ({ children }: { children?: ReactNode }) => <span data-testid="flow-label">{children}</span>,
  useMap: () => ({ setView: vi.fn(), fitBounds: vi.fn() }),
}));

const apiGet = vi.fn();
/** The cross-source lookups, without the route-picks call every relayed route makes (#6991). */
const crossSourceCalls = () => apiGet.mock.calls.map((c) => String(c[0])).filter((url) => url.includes('/hop-candidates'));
vi.mock('../../services/api', () => ({
  default: { get: (...a: unknown[]) => apiGet(...a) },
}));

import MeshCoreMessageRouteModal from './MeshCoreMessageRouteModal';
import type { MeshCoreMessage } from './hooks/useMeshCore';
import type { MeshCoreContact } from '../../utils/meshcoreHelpers';

const msg = (over: Partial<MeshCoreMessage> = {}): MeshCoreMessage => ({
  id: 'm1',
  fromPublicKey: 'deadbeefcafe',
  fromName: 'Sender',
  text: 'test ping',
  timestamp: Date.now(),
  hopCount: 2,
  routePath: 'a3,7f',
  ...over,
});

const contacts: MeshCoreContact[] = [
  { publicKey: 'a3' + 'b'.repeat(62), advType: 2, advName: 'Hilltop' },
  { publicKey: '7f' + 'c'.repeat(62), advType: 3, advName: 'Downtown Room' },
];

describe('MeshCoreMessageRouteModal', () => {
  it('shows message details and resolves relay hashes to repeater names', () => {
    render(
      <MeshCoreMessageRouteModal
        message={msg()}
        fromLabel="Sender"
        contacts={contacts}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('Message Route')).toBeTruthy();
    expect(screen.getByText('Sender')).toBeTruthy();
    expect(screen.getByText('test ping')).toBeTruthy();
    // Each hop resolves to its repeater name on its own row.
    expect(screen.getByText('Hilltop')).toBeTruthy();
    expect(screen.getByText('Downtown Room')).toBeTruthy();
    // The redundant "Resolved" summary row is gone (#6190).
    expect(document.querySelector('.mc-route-resolved')).toBeNull();
    expect(screen.queryByText('Resolved')).toBeNull();
    // Hash width inferred from the hop hex length (2 chars = 1 byte).
    expect(screen.getByText('1 B')).toBeTruthy();
  });

  it('leaves unknown hashes raw and annotates collisions as a best guess', () => {
    const twins: MeshCoreContact[] = [
      { publicKey: 'a3' + 'b'.repeat(62), advType: 2, advName: 'Twin One' },
      { publicKey: 'a3' + 'c'.repeat(62), advType: 2, advName: 'Twin Two' },
    ];
    render(
      <MeshCoreMessageRouteModal
        message={msg({ routePath: 'a3,ff' })}
        fromLabel="Sender"
        contacts={twins}
        onClose={() => {}}
      />,
    );
    // Collision → alphabetical first (no positions) + best-guess note.
    expect(screen.getAllByText(/best guess of/).length).toBeGreaterThan(0);
    // The best-guess name shows on its hop row.
    expect(screen.getByText('Twin One')).toBeTruthy();
    // Unknown hash "ff" falls back to its raw hex on the hop row.
    expect(screen.getByText('ff')).toBeTruthy();
    // Per-hop row text is split around the arrow icon — match on substring.
    expect(screen.getAllByText(/unknown repeater/).length).toBeGreaterThan(0);
    // No redundant "Resolved" summary row (#6190).
    expect(document.querySelector('.mc-route-resolved')).toBeNull();
  });

  it('shows the direct fallback when the message has no relay path', () => {
    render(
      <MeshCoreMessageRouteModal
        message={msg({ routePath: null, hopCount: 0 })}
        fromLabel="Sender"
        contacts={contacts}
        onClose={() => {}}
      />,
    );
    expect(screen.getByText('Direct (no relays)')).toBeTruthy();
  });

  describe('last-hop signal (#6551)', () => {
    const signalRow = () => screen.getByText('Last hop signal').nextElementSibling?.textContent ?? '';

    it('attributes a relayed message\'s SNR/RSSI to the final hop', () => {
      render(<MeshCoreMessageRouteModal message={msg({ snr: 6.25, rssi: -92 })} fromLabel="Sender" contacts={contacts} onClose={() => {}} />);
      expect(signalRow()).toBe('SNR 6.3 dB · RSSI -92 dBm (from hop #2)');
    });

    it('attributes a direct message\'s SNR to the sender and omits absent RSSI', () => {
      render(<MeshCoreMessageRouteModal message={msg({ routePath: null, hopCount: 0, snr: -3.5 })} fromLabel="Sender" contacts={contacts} onClose={() => {}} />);
      expect(signalRow()).toBe('SNR -3.5 dB (from sender)');
    });

    it('falls back to "last repeater" when hops are known but the path is not', () => {
      render(<MeshCoreMessageRouteModal message={msg({ routePath: null, hopCount: 3, snr: 1 })} fromLabel="Sender" contacts={contacts} onClose={() => {}} />);
      expect(signalRow()).toBe('SNR 1.0 dB (from last repeater)');
    });

    it('hides the row when SNR is absent', () => {
      render(<MeshCoreMessageRouteModal message={msg({ rssi: -90 })} fromLabel="Sender" contacts={contacts} onClose={() => {}} />);
      expect(screen.queryByText('Last hop signal')).toBeNull();
    });
  });

  it('invokes onClose from the close button and backdrop, not the content', () => {
    const onClose = vi.fn();
    const { container } = render(
      <MeshCoreMessageRouteModal
        message={msg()}
        fromLabel="Sender"
        contacts={contacts}
        onClose={onClose}
      />,
    );
    fireEvent.click(container.querySelector('.mcpm-modal-content')!);
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(screen.getByLabelText('Close'));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(container.querySelector('.mcpm-modal')!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('is an accessible dialog: role/aria set, focused on mount, Escape closes', () => {
    const onClose = vi.fn();
    const { container } = render(
      <MeshCoreMessageRouteModal
        message={msg()}
        fromLabel="Sender"
        contacts={contacts}
        onClose={onClose}
      />,
    );
    const content = container.querySelector('.mcpm-modal-content')!;
    expect(content.getAttribute('role')).toBe('dialog');
    expect(content.getAttribute('aria-modal')).toBe('true');
    expect(document.activeElement).toBe(content);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  describe('packet-flow map', () => {
    const positioned: MeshCoreContact[] = [
      { publicKey: 'a3' + 'b'.repeat(62), advType: 2, advName: 'Hilltop', latitude: 30.0, longitude: -90.0 },
      { publicKey: '7f' + 'c'.repeat(62), advType: 3, advName: 'Downtown Room', latitude: 30.0, longitude: -89.9 },
    ];

    it('renders the flow map with numbered hop labels when all hops have positions', () => {
      render(
        <MeshCoreMessageRouteModal
          message={msg()}
          fromLabel="Sender"
          contacts={positioned}
          onClose={() => {}}
        />,
      );
      expect(screen.getByTestId('base-map')).toBeTruthy();
      expect(screen.getByTestId('flow-line')).toBeTruthy();
      const labels = screen.getAllByTestId('flow-label').map((el) => el.textContent);
      expect(labels).toContain('#1 Hilltop');
      expect(labels).toContain('#2 Downtown Room');
    });

    it('prepends the sender and appends the local node when they have positions', () => {
      // The `(local)` suffix stays as display text (#4438); the modal keys
      // off `isLocal`, not this fixture's advName string.
      const withEndpoints: MeshCoreContact[] = [
        ...positioned,
        { publicKey: 'deadbeefcafe' + 'e'.repeat(52), advType: 1, advName: 'Sender Node', latitude: 30.0, longitude: -90.1 },
        { publicKey: '99' + 'f'.repeat(62), advType: 1, advName: 'Base (local)', isLocal: true, latitude: 30.0, longitude: -89.8 },
      ];
      render(
        <MeshCoreMessageRouteModal
          message={msg()}
          fromLabel="Sender"
          contacts={withEndpoints}
          onClose={() => {}}
        />,
      );
      const labels = screen.getAllByTestId('flow-label').map((el) => el.textContent);
      expect(labels[0]).toBe('Sender');
      expect(labels[labels.length - 1]).toBe('You');
      expect(labels).toHaveLength(4);
    });

    it('T-C4 negative control: a positioned contact named "(local)" without isLocal is NOT treated as the local node', () => {
      // Same fixture as above, but `isLocal` is false — this is the exact
      // bug #4438 exists to fix. Before the fix, the modal matched on the
      // advName substring and this contact was appended as "You" too.
      const withEndpoints: MeshCoreContact[] = [
        ...positioned,
        { publicKey: 'deadbeefcafe' + 'e'.repeat(52), advType: 1, advName: 'Sender Node', latitude: 30.0, longitude: -90.1 },
        { publicKey: '99' + 'f'.repeat(62), advType: 1, advName: 'Imposter (local)', isLocal: false, latitude: 30.0, longitude: -89.8 },
      ];
      render(
        <MeshCoreMessageRouteModal
          message={msg()}
          fromLabel="Sender"
          contacts={withEndpoints}
          onClose={() => {}}
        />,
      );
      const labels = screen.getAllByTestId('flow-label').map((el) => el.textContent);
      expect(labels).not.toContain('You');
      // Sender + 2 hops only — no local endpoint appended.
      expect(labels).toHaveLength(3);
    });

    it('shows no map when any hop lacks a position', () => {
      const partial: MeshCoreContact[] = [
        { publicKey: 'a3' + 'b'.repeat(62), advType: 2, advName: 'Hilltop', latitude: 30.0, longitude: -90.0 },
        { publicKey: '7f' + 'c'.repeat(62), advType: 3, advName: 'Downtown Room' }, // no position
      ];
      render(
        <MeshCoreMessageRouteModal
          message={msg()}
          fromLabel="Sender"
          contacts={partial}
          onClose={() => {}}
        />,
      );
      expect(screen.queryByTestId('base-map')).toBeNull();
    });

    it('shows no map when a hop is unknown, even if others are positioned', () => {
      render(
        <MeshCoreMessageRouteModal
          message={msg({ routePath: 'a3,ff' })}
          fromLabel="Sender"
          contacts={positioned}
          onClose={() => {}}
        />,
      );
      expect(screen.queryByTestId('base-map')).toBeNull();
    });
  });

  describe('cross-source fallback (#5909)', () => {
    const otherKey = (prefix: string, fill: string) => prefix + fill.repeat(64 - prefix.length);
    const local: MeshCoreContact = {
      publicKey: 'ee' + 'e'.repeat(62), advType: 1, advName: 'Me', isLocal: true, latitude: 51.92, longitude: 4.48,
    };
    const own: MeshCoreContact[] = [
      { publicKey: 'a3' + 'b'.repeat(62), advType: 2, advName: 'Hilltop', latitude: 51.9, longitude: 4.4 },
      local,
    ];
    const envelope = (candidates: Record<string, unknown[]>, enabled = true) => ({ success: true, data: { enabled, candidates } });

    it('asks only for hops own contacts left unknown, and labels a single match "via" its source', async () => {
      apiGet.mockReset().mockResolvedValue(envelope({
        '7f': [{ name: 'NL-RTM-RPT-01', publicKey: otherKey('7f', 'a'), sourceId: 'mq', sourceName: 'DutchMeshcore' }],
      }));
      render(
        <MeshCoreMessageRouteModal message={msg()} fromLabel="Sender" contacts={own} sourceId="src-1" onClose={() => {}} />,
      );
      await waitFor(() => expect(screen.getByText('NL-RTM-RPT-01')).toBeTruthy());
      expect(crossSourceCalls()).toEqual(['/api/sources/src-1/meshcore/hop-candidates?prefixes=7f']);
      expect(screen.getByText('(via DutchMeshcore)')).toBeTruthy();
      // The own match is unchanged and carries no "via".
      expect(screen.getAllByText('Hilltop').length).toBeGreaterThan(0);
      expect(screen.queryByText(/candidates/)).toBeNull();
    });

    it('shows a ranked collision as a tentative guess with the full list on expand, and no map', async () => {
      apiGet.mockReset().mockResolvedValue(envelope({
        '7f': [
          { name: 'Far Rpt', publicKey: otherKey('7f', 'a'), sourceId: 'mq', sourceName: 'DutchMeshcore', latitude: 40, longitude: -74 },
          { name: 'NL-RTM-RPT-01', publicKey: otherKey('7f', 'b'), sourceId: 'mq', sourceName: 'DutchMeshcore', latitude: 51.91, longitude: 4.47 },
          { name: 'Unplaced', publicKey: otherKey('7f', 'c'), sourceId: 'mq2', sourceName: 'Other Feed' },
        ],
      }));
      render(
        <MeshCoreMessageRouteModal message={msg()} fromLabel="Sender" contacts={own} sourceId="src-1" onClose={() => {}} />,
      );
      await waitFor(() => expect(screen.getAllByText('NL-RTM-RPT-01?').length).toBeGreaterThan(0));
      expect(screen.getByText('(via DutchMeshcore, 3 candidates)')).toBeTruthy();
      const summary = screen.getByText('Show all 3 candidates (nearest first)');
      fireEvent.click(summary);
      const items = Array.from(document.querySelectorAll('details li')).map((li) => li.textContent);
      expect(items[0]).toContain('NL-RTM-RPT-01');
      expect(items[1]).toContain('Far Rpt');
      expect(items[2]).toContain('Unplaced');
      expect(items[2]).toContain('via Other Feed');
      // A guess never draws the flow map.
      expect(screen.queryByTestId('base-map')).toBeNull();
    });

    it('shows "N candidates" with no guess when nothing can be ranked', async () => {
      apiGet.mockReset().mockResolvedValue(envelope({
        '7f': [
          { name: 'Bravo', publicKey: otherKey('7f', 'a'), sourceId: 'mq', sourceName: 'Feed' },
          { name: 'Alpha', publicKey: otherKey('7f', 'b'), sourceId: 'mq', sourceName: 'Feed' },
        ],
      }));
      render(
        <MeshCoreMessageRouteModal
          message={msg({ routePath: '7f' })}
          fromLabel="Sender"
          contacts={[]}
          sourceId="src-1"
          onClose={() => {}}
        />,
      );
      await waitFor(() => expect(screen.getByText('2 candidates')).toBeTruthy());
      expect(screen.getByText('Show all 2 candidates')).toBeTruthy();
      expect(screen.queryByText(/\?$/)).toBeNull();
    });

    it('does not call the server when every hop resolved, or with no sourceId', () => {
      apiGet.mockReset().mockResolvedValue(envelope({}));
      const both: MeshCoreContact[] = [...own, { publicKey: '7f' + 'c'.repeat(62), advType: 3, advName: 'Downtown Room' }];
      render(<MeshCoreMessageRouteModal message={msg()} fromLabel="Sender" contacts={both} sourceId="src-1" onClose={() => {}} />);
      render(<MeshCoreMessageRouteModal message={msg()} fromLabel="Sender" contacts={own} onClose={() => {}} />);
      expect(crossSourceCalls()).toEqual([]);
    });

    it('keeps the hop unknown when the server reports the toggle off', async () => {
      apiGet.mockReset().mockResolvedValue(envelope({ '7f': [{ name: 'Leak', publicKey: otherKey('7f', 'a'), sourceId: 'mq', sourceName: 'X' }] }, false));
      render(<MeshCoreMessageRouteModal message={msg()} fromLabel="Sender" contacts={own} sourceId="src-1" onClose={() => {}} />);
      await waitFor(() => expect(crossSourceCalls()).toHaveLength(1));
      expect(screen.queryByText('Leak')).toBeNull();
      expect(screen.getByText('unknown repeater')).toBeTruthy();
    });
  });
});
