/**
 * @vitest-environment jsdom
 *
 * #6843 / #6841 in the Workspace: a lookup-only MQTT bridge opens at
 * `/source/<id>/settings/mqtt-bridge`, any other page of it redirects there,
 * and its Lookup-only switch asks in the app's sheet, not window.confirm.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { renderSettings } from './renderSettings';
import { meshmonitorFixtures } from './meshmonitorFixtures';
import { athensFixture } from '../../__fixtures__/athens';
import type { FixtureHandler } from '../../__fixtures__/fixtureApi';

vi.mock('../../../contexts/WebSocketContext', async (orig) => ({
  ...(await orig<object>()),
  WebSocketProvider: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));
vi.mock('../../../components/BBoxMapEditor', () => ({ default: () => <div data-testid="bbox-editor" /> }));

afterEach(() => vi.restoreAllMocks());

const T = { timeout: 10_000 };
const LOOKUP = 'src-lookup';
const URL_VALUE = 'mqtts://lookup.example:8883';

function lookupFixtures(lookupOnly: boolean): Record<string, FixtureHandler> {
  const source = {
    id: LOOKUP,
    name: 'CA feed',
    type: 'mqtt_bridge',
    enabled: true,
    lookupOnly,
    config: { upstream: { url: URL_VALUE }, subscriptions: ['msh/CA/#'], mode: 'subscribe_only', lookupOnly, lookupRetentionDays: 7 },
    createdAt: 0,
    updatedAt: 0,
    radio: null,
  };
  return {
    ...meshmonitorFixtures(),
    'GET /api/sources': () => [...athensFixture.sources, source],
    'GET /api/sources/:id': (url: URL) => (url.pathname.endsWith(`/${LOOKUP}`) ? source : undefined),
    'GET /api/sources/:id/status': (url: URL) =>
      url.pathname.includes(`/${LOOKUP}/`)
        ? { sourceId: LOOKUP, sourceName: source.name, sourceType: 'mqtt_bridge', connected: true, nodeCount: 12, activeNodeCount: 9 }
        : athensFixture.statuses[url.pathname.split('/')[3]],
    'PUT /api/sources/:id': () => source,
  };
}

const lookupSwitch = () => screen.findByRole('switch', { name: /Lookup-only: use this feed only to fill in NodeInfo/ }, T);

describe('lookup-only MQTT bridge in the Workspace (#6843)', () => {
  it('renders its bridge settings at /source/<id>/settings/mqtt-bridge', async () => {
    renderSettings(`/source/${LOOKUP}/settings/mqtt-bridge`, { fixtures: lookupFixtures(true) });
    expect(await screen.findByDisplayValue(URL_VALUE, {}, T)).toBeInTheDocument();
    expect(await lookupSwitch()).toBeChecked();
  });

  it.each(['', 'map', 'messages', 'nodes'])('redirects /%s to the bridge settings', async (page) => {
    renderSettings(`/source/${LOOKUP}/${page}`, { fixtures: lookupFixtures(true) });
    expect(await screen.findByDisplayValue(URL_VALUE, {}, T)).toBeInTheDocument();
    expect(screen.queryByTestId('page-app')).not.toBeInTheDocument();
  });

  it('switches Lookup-only off with no confirm (#6843), and asks in the sheet before turning it on (#6841)', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm');
    renderSettings(`/source/${LOOKUP}/settings/mqtt-bridge`, { fixtures: lookupFixtures(true) });
    const toggle = await lookupSwitch();
    fireEvent.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(screen.queryByRole('button', { name: 'Turn on Lookup-only' })).not.toBeInTheDocument();

    fireEvent.click(toggle);
    fireEvent.click(await screen.findByRole('button', { name: 'Turn on Lookup-only' }, T));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
