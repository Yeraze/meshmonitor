/** @vitest-environment jsdom */
/**
 * Every Classic channel picker labels an unnamed primary with its modem preset,
 * the server's `displayName`, and keeps the channel id it saves (#7024).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render } from '@testing-library/react';
import type { Channel } from '../types/device';

const { seen, probe, none } = vi.hoisted(() => {
  const seen: Record<string, Array<{ id: number; name: string }>> = {};
  return {
    seen,
    probe: (key: string) => ({
      default: ({ channels }: { channels: Array<{ id: number; name: string }> }) => {
        seen[key] = channels.map(({ id, name }) => ({ id, name }));
        return null;
      },
    }),
    none: () => ({ default: () => null }),
  };
});

vi.mock('./AutoWelcomeSection', () => probe('welcome'));
vi.mock('./AutoAcknowledgeSection', () => probe('ack'));
vi.mock('./AutoAnnounceSection', () => probe('announce'));
vi.mock('./AutoResponderSection', () => probe('responder'));
vi.mock('./TimerTriggersSection', () => probe('timer'));
vi.mock('./GeofenceTriggersSection', () => probe('geofence'));
vi.mock('./SectionNav', none);
vi.mock('./AirtimeCutoffSection', none);
vi.mock('./AutoFavoriteSection', none);
vi.mock('./AutoTracerouteSection', none);
vi.mock('./AutoLocalStatsSection', none);
vi.mock('./AutoPingSection', none);
vi.mock('./AutoHeapManagementSection', none);
vi.mock('./RemoteAdminScannerSection', none);
vi.mock('./AutoTimeSyncSection', none);
vi.mock('./forwarding/ForwardingSection', none);
vi.mock('./AutoKeyManagementSection', none);
vi.mock('./AutoDeleteByDistanceSection', none);
vi.mock('./IgnoredNodesSection', none);
vi.mock('./AutomationMeshWarning', () => ({ AutomationMeshWarning: () => null }));
vi.mock('./AutomationTokenReference', () => ({ AutomationTokenReference: () => null }));
vi.mock('../contexts/AutomationContext', () => ({ useAutomation: () => ({}) }));
vi.mock('../contexts/SettingsContext', () => ({ useSettings: () => ({}) }));
vi.mock('../contexts/AuthContext', () => ({ useAuth: () => ({ hasPermission: () => true }) }));
vi.mock('../contexts/SourceContext', () => ({ useSource: () => ({ sourceId: 'src-a', sourceName: 'A' }) }));

import { MemoryRouter } from 'react-router-dom';
import AutomationTab from './AutomationTab';

describe('AutomationTab channel labels (#7024)', () => {
  beforeEach(() => { for (const key of Object.keys(seen)) delete seen[key]; });

  it('passes the display name to every channel picker', () => {
    const channels = [
      { id: 0, name: '', displayName: 'NarrowFast' },
      { id: 1, name: 'LongFast', displayName: 'LongFast' },
      { id: 2, name: 'Old server' },
    ] as Channel[];
    render(
      <MemoryRouter>
        <AutomationTab baseUrl="" channels={channels} nodes={[]} currentNodeId="!1" />
      </MemoryRouter>,
    );
    const expected = [{ id: 0, name: 'NarrowFast' }, { id: 1, name: 'LongFast' }, { id: 2, name: 'Old server' }];
    expect(seen).toEqual(Object.fromEntries(
      ['welcome', 'ack', 'announce', 'responder', 'timer', 'geofence'].map((key) => [key, expected]),
    ));
  });
});
