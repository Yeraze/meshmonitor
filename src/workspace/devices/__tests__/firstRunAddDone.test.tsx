/**
 * @vitest-environment jsdom
 *
 * First run's Add device (#6365 follow-up): once the device is saved, both
 * ways out of the flow (Open, and "Save anyway, connect later") land on the
 * new device, in place of the flow's URL, so Back goes to where the flow was
 * opened and no extra entry is left in history.
 */
import { describe, it, expect } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { useLocation, useNavigate } from 'react-router-dom';
import { NEW_ID, devicesFixtures } from '../../__fixtures__/devices';
import { newServerLog } from '../../__fixtures__/server';
import { renderWorkspace } from '../../test/renderWorkspace';
import { ToastProvider } from '../../../components/ToastContainer';
import { SettingsProvider } from '../../../contexts/SettingsContext';
import { appBasename } from '../../../init';
import { Route, Routes } from 'react-router-dom';
import WorkspaceShell from '../../shell/WorkspaceShell';
import { ServerRoutes } from '../../server/ServerRoutes';
import { serverFixtures, SERVER_SETTINGS } from '../../__fixtures__/server';

let back: () => void = () => {};
function Where() {
  const location = useLocation();
  const navigate = useNavigate();
  back = () => void navigate(-1);
  return <output data-testid="where" data-key={location.key}>{location.pathname}</output>;
}
const where = () => screen.getByTestId('where');

function renderFirstRun(outcome: 'connected' | 'failed') {
  const log = newServerLog();
  const fixtures = devicesFixtures(log, { outcome, stays: true });
  let list: unknown[] = [];
  return renderWorkspace(
    <ToastProvider>
      <SettingsProvider baseUrl={appBasename}>
        <WorkspaceShell>
          <Routes>
            <Route path="/server/*" element={<ServerRoutes />} />
            <Route path="*" element={null} />
          </Routes>
          <Where />
        </WorkspaceShell>
      </SettingsProvider>
    </ToastProvider>,
    {
      route: '/',
      fixtures: {
        ...serverFixtures(log, SERVER_SETTINGS),
        ...fixtures,
        'GET /api/sources': () => list,
        'POST /api/sources': (u, init) => {
          const created = { id: NEW_ID, ...JSON.parse(String(init?.body)) };
          list = [created];
          return created;
        },
      },
    },
  );
}

async function addFromFirstRun() {
  fireEvent.click(await screen.findByRole('link', { name: 'Add your first device' }));
  const dialog = await screen.findByRole('dialog', { name: 'Add device' });
  fireEvent.click(within(dialog).getByRole('radio', { name: 'Meshtastic node' }));
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
  fireEvent.change(await within(dialog).findByLabelText('Host / IP'), { target: { value: '192.168.1.40' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }));
  fireEvent.change(await within(dialog).findByLabelText('Name'), { target: { value: 'Station G2' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
  return dialog;
}

/** Back once reaches the welcome URL; Back again has nowhere older to go (the same entry). */
async function expectOneEntryBehind() {
  act(() => back());
  await waitFor(() => expect(where()).toHaveTextContent(/^\/$/));
  const key = where().dataset.key;
  act(() => back());
  await new Promise((r) => setTimeout(r, 20));
  expect(where().dataset.key).toBe(key);
}

describe('first run: Add device', () => {
  it('Save anyway lands on the new device, not the Overview', async () => {
    renderFirstRun('failed');
    const dialog = await addFromFirstRun();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Save anyway, connect later' }));
    await waitFor(() => expect(where()).toHaveTextContent(`/source/${NEW_ID}`));
    expect(screen.queryByRole('dialog', { name: 'Add device' })).toBeNull();
    await expectOneEntryBehind();
  });

  it('Open lands on the new device and leaves no extra entry behind it', async () => {
    renderFirstRun('connected');
    const dialog = await addFromFirstRun();
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Open Station G2' }));
    await waitFor(() => expect(where()).toHaveTextContent(`/source/${NEW_ID}`));
    await expectOneEntryBehind();
  });

  it('Cancel still goes back to the welcome page', async () => {
    renderFirstRun('connected');
    fireEvent.click(await screen.findByRole('link', { name: 'Add your first device' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Welcome to MeshMonitor')).toBeInTheDocument();
  });
});
