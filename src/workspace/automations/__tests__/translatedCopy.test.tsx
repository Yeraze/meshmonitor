/**
 * @vitest-environment jsdom
 *
 * Automation copy that used to be hardcoded English now comes from en.json
 * (#6365): the variable name check and placeholders, Run now's status and its
 * no-reason fallback, the new-rule name placeholder, and the Delete by
 * Distance log's threshold, which follows the viewer's distance unit.
 */
import { describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { athensFixture as A } from '../../__fixtures__/athens';
import { g2AutomationSettings } from '../../__fixtures__/automations';
import { renderRules } from './renderRules';
import { AUTO, renderAutomations } from './renderAutomations';

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./socketMock')).socketMock(orig));
vi.mock('../../../App', async () => ({ default: (await import('../../__tests__/pageStub')).pageStub('app') }));

const runNow = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Run now' }));
  const sheet = await screen.findByRole('dialog', { name: 'Run this automation now?' });
  fireEvent.click(within(sheet).getByRole('button', { name: 'Run now' }));
};
const runReply = (data: unknown) => ({ 'POST /api/automations/:id/run-now': () => ({ success: true, data }) });

describe('translated automation copy', () => {
  it('Variables: the name check and both placeholders come from en.json', async () => {
    renderRules('/overview/automations/variables');
    await screen.findByText('lowBatteryThreshold');
    const name = screen.getByRole('textbox', { name: 'Name' });
    expect(name).toHaveAttribute('placeholder', 'e.g. lowBatteryThreshold');
    fireEvent.change(screen.getByRole('combobox', { name: 'Type' }), { target: { value: 'flag' } });
    expect(screen.getByRole('textbox', { name: /Flag auto-clear/ })).toHaveAttribute('placeholder', 'e.g. 86400');
    fireEvent.change(name, { target: { value: 'bad name' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create variable' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Name must be a letters/digits/underscore identifier (no dots or spaces) — needed so {{ var.name.field }} can index JSON.',
    );
  });

  it('a new rule\'s name placeholder comes from en.json', async () => {
    renderRules('/automations/new');
    expect(await screen.findByRole('textbox', { name: 'Name' })).toHaveAttribute('placeholder', 'e.g. Ping responder');
  });

  it('Run now names a failed run\'s status in words', async () => {
    renderRules('/automations/e7', { fixtures: runReply({ ran: true, status: 'failed', actions: [{ nodeId: 'a0', ok: false }] }) });
    await runNow();
    expect(await screen.findByText('Fired: failed (1 action dispatched).')).toBeInTheDocument();
  });

  it('Run now with no reason says so in words', async () => {
    renderRules('/automations/e7', { fixtures: runReply({ ran: false }) });
    await runNow();
    expect(await screen.findByText('Did not fire: unknown reason.')).toBeInTheDocument();
  });

  it('Delete by Distance log shows the threshold in km by default', async () => {
    renderAutomations(`${AUTO}/auto-delete-by-distance`);
    const log = await screen.findByRole('region', { name: 'Activity Log' });
    expect(await within(log).findByText(/Threshold: 150 km$/)).toBeInTheDocument();
  });

  it('Delete by Distance log shows the threshold in miles when the viewer uses miles', async () => {
    renderAutomations(`${AUTO}/auto-delete-by-distance`, {
      fixtures: { 'GET /api/settings': () => ({ ...A.settings, ...g2AutomationSettings, distanceUnit: 'mi' }) },
    });
    await screen.findByLabelText('Distance Threshold (mi)');
    const log = screen.getByRole('region', { name: 'Activity Log' });
    expect(await within(log).findByText(/Threshold: 93 mi$/)).toBeInTheDocument();
    expect(within(log).queryByText(/km/)).toBeNull();
  });
});
