/**
 * @vitest-environment jsdom
 *
 * Info › Mesh's network survey shows its times in the viewer's time and date
 * format, as Classic's Info tab passes them (InfoTab).
 */
import { describe, it, expect, vi } from 'vitest';
import { screen } from '@testing-library/react';
import { athensFixture } from '../../__fixtures__/athens';
import { G2, renderTools } from './renderTools';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('../../meshcore/__tests__/mocks')).wsMock(orig));
vi.mock('../../../components/TelemetryGraphs', () => ({ default: () => <div data-testid="telemetry-graphs" /> }));
vi.mock('../../../components/PacketRateGraphs', () => ({ default: () => <div data-testid="packet-rate-graphs" /> }));
vi.mock('../../../components/TransportSeriesGraphs', () => ({ default: () => <div data-testid="transport-series" /> }));
vi.mock('../../../components/survey/NetworkSurveyPanel', () => ({
  default: (p: { timeFormat?: string; dateFormat?: string }) => <output data-testid="survey">{`${p.timeFormat} ${p.dateFormat}`}</output>,
}));

describe('Info › Mesh network survey', () => {
  it('gets the viewer\'s time and date format', async () => {
    renderTools(`${G2}/info/mesh`, {
      fixtures: { 'GET /api/settings': () => ({ ...athensFixture.settings, timeFormat: '12', dateFormat: 'DD/MM/YYYY' }) },
    });
    expect(await screen.findByTestId('survey')).toHaveTextContent('12 DD/MM/YYYY');
  });
});
