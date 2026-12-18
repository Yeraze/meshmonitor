/**
 * @vitest-environment jsdom
 *
 * Node display's sign-flip range is stored in km and shown in the viewer's
 * unit (#6365). Shown in miles and committed unchanged, it must not move the
 * stored km value (102 km used to come back as 101 km after one round trip).
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { SOURCE_IDS } from '../../__fixtures__/athens';
import { g2, renderSettings } from './renderSettings';
import { meshmonitorServer } from './meshmonitorFixtures';
import { posted } from './settingsPosts';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };

function renderInMiles() {
  const server = meshmonitorServer();
  const get = server.fixtures['GET /api/settings']!;
  renderSettings(`${g2}/settings/node-display`, {
    fixtures: {
      ...server.fixtures,
      'GET /api/settings': (url, init) => ({
        ...(get(url, init) as object),
        distanceUnit: 'mi',
        signFlipCorrectionEnabled: 'true',
        signFlipCorrectionRangeKm: '102',
      }),
    },
  });
}

describe('sign-flip range in miles', () => {
  it('committing the shown value unchanged writes nothing', async () => {
    renderInMiles();
    const field = await screen.findByLabelText('Range (mi)', {}, T);
    await waitFor(() => expect(field).toHaveValue(63));
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '64' } });
    fireEvent.change(field, { target: { value: '63' } });
    fireEvent.blur(field);
    await act(async () => new Promise((r) => setTimeout(r, 50)));
    expect(posted().filter((p) => 'signFlipCorrectionRangeKm' in p.body)).toEqual([]);
  });

  it('a real edit still saves, in km', async () => {
    renderInMiles();
    const field = await screen.findByLabelText('Range (mi)', {}, T);
    await waitFor(() => expect(field).toHaveValue(63));
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '64' } });
    fireEvent.blur(field);
    await waitFor(() =>
      expect(posted()).toEqual([{ path: '/api/settings', sourceId: SOURCE_IDS.g2, body: { signFlipCorrectionRangeKm: '103' } }]),
    );
  });
});
