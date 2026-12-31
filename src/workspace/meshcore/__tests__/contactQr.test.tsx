/**
 * @vitest-environment jsdom
 *
 * Workspace integration tests for MeshCore contact QR Code sheets and
 * aligned Export/QR security gates (#6257):
 * - ContactPage (dedicated QR Code button & Data menu item alongside Export)
 * - MeshCoreInfoPage (self node QR export)
 * - MeshCoreRoom (room server QR export before and after login)
 * - Auth, nodes:read, Companion, connected, onDevice, and inline error isolation
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { MC, mcContacts, mcStatus } from '../../__fixtures__/meshcore';
import { syncRoomSessionsOwner } from '../roomSessions';
import { HELTEC, renderMeshCore } from './renderMeshCore';

afterEach(() => syncRoomSessionsOwner('test-reset'));

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));
vi.mock('../../../components/common/QrCodeCanvas', () => ({
  QrCodeCanvas: ({ value }: { value: string }) => <canvas data-testid="qr-canvas" data-value={value} />,
}));

const ANON_PUBLIC_AUTH = {
  'GET /api/auth/status': () => ({
    authenticated: false,
    user: null,
    permissions: {
      global: {},
      bySource: {
        'src-heltec': {
          connection: { read: true, write: false },
          nodes: { read: true, write: false },
          messages: { read: true, write: false },
        },
      },
    },
    publicInstance: { enabled: true, hideLongNames: false, hidePublicKeys: false, roundTimestamps: false, hideMessageText: false },
  }),
};

describe('Workspace MeshCore contact QR sheets', () => {
  it('opens the Contact QR sheet from the dedicated QR Code button alongside Export and sends zero RF writes', async () => {
    const { log } = renderMeshCore(`${HELTEC}/node/${MC.nikos}`);
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });

    expect(screen.getByRole('button', { name: 'Export meshcore://' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(await within(sheet).findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://04a3b7');
    expect(within(sheet).getByRole('textbox', { name: 'MeshCore contact URL' })).toHaveValue('meshcore://04a3b7');
    expect(log.writes).toHaveLength(0);
  });

  it('disables Export and QR Code when a contact is not on the Companion radio (onDevice === false)', async () => {
    renderMeshCore(`${HELTEC}/node/${MC.glyfada}`);
    await screen.findByRole('heading', { level: 1, name: 'Glyfada Beach' });

    const exportBtn = screen.getByRole('button', { name: 'Export meshcore://' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(exportBtn).toBeDisabled();
    expect(qrBtn).toBeDisabled();
    expect(exportBtn).toHaveAttribute(
      'title',
      "This node is not in the radio's contact list. Add it to the radio first.",
    );
    expect(qrBtn).toHaveAttribute(
      'title',
      "This node is not in the radio's contact list. Add it to the radio first.",
    );
  });

  it('opens the Contact QR sheet for a repeater from the Data menu', async () => {
    renderMeshCore(`${HELTEC}/node/${MC.lycabettus}`, { phone: true });
    await screen.findByRole('heading', { level: 1, name: 'Lycabettus Repeater' });

    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    const panel = await screen.findByRole('tabpanel');
    expect(within(panel).getByRole('button', { name: /Export meshcore:\/\// })).toBeEnabled();
    fireEvent.click(within(panel).getByRole('button', { name: /^QR Code/ }));

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(await within(sheet).findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://04a3b7');
    expect(within(sheet).getByText('Repeater')).toBeInTheDocument();
  });

  it('disables Export and QR Code for unauthenticated public-instance viewers and shows the sign-in reason visibly', async () => {
    renderMeshCore(`${HELTEC}/node/${MC.nikos}`, { fixtures: ANON_PUBLIC_AUTH });
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });

    const exportBtn = screen.getByRole('button', { name: 'Export meshcore://' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(exportBtn).toBeDisabled();
    expect(qrBtn).toBeDisabled();
    expect(exportBtn).toHaveAttribute('title', 'Sign in to export contacts.');
    expect(qrBtn).toHaveAttribute('title', 'Sign in to export contacts.');
    // Visible helper paragraph must not be masked by Share contact's nodes:write reason.
    expect(screen.getByText('Sign in to export contacts.')).toBeInTheDocument();
  });

  it('disables Export and QR Code on ContactPage when disconnected', async () => {
    const offline = { ...mcStatus, connected: false };
    renderMeshCore(`${HELTEC}/node/${MC.nikos}`, {
      fixtures: {
        'GET /api/sources/:id/meshcore/status': () => ({ success: true, data: offline }),
        'GET /api/sources/:id/meshcore/snapshot': () => ({
          success: true,
          data: { status: offline, contacts: mcContacts, nodes: [], messages: [], seqCursor: 0 },
        }),
      },
    });
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });

    expect(screen.getByRole('button', { name: 'Export meshcore://' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'QR Code' })).toBeDisabled();
  });

  it('exports the local node ("self") from MeshCoreInfoPage', async () => {
    const { log } = renderMeshCore(`${HELTEC}/info`);
    const qrBtn = await screen.findByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(await within(sheet).findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://04a3b7');
    expect(within(sheet).getByText('Heltec MeshCore')).toBeInTheDocument();
    expect(log.writes).toHaveLength(0);
  });

  it('hides the self QR Code button on MeshCoreInfoPage for unauthenticated or disconnected viewers', async () => {
    const { unmount } = renderMeshCore(`${HELTEC}/info`, { fixtures: ANON_PUBLIC_AUTH });
    await screen.findByText('Heltec V3');
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    unmount();

    const offline = { ...mcStatus, connected: false };
    renderMeshCore(`${HELTEC}/info`, {
      fixtures: {
        'GET /api/sources/:id/meshcore/status': () => ({ success: true, data: offline }),
        'GET /api/sources/:id/meshcore/snapshot': () => ({
          success: true,
          data: { status: offline, contacts: mcContacts, nodes: [], messages: [], seqCursor: 0 },
        }),
      },
    });
    await screen.findByText('Heltec V3');
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('opens the room server QR sheet before logging in (0 RF writes) and keeps failures inline without polluting MeshCoreErrorBar', async () => {
    const { log } = renderMeshCore(`${HELTEC}/room/${MC.athensRoom}`, {
      fixtures: {
        'GET /api/sources/:id/meshcore/contacts/:pk/export': () => ({
          success: false,
          error: 'Contact missing from Companion flash',
        }),
      },
    });

    // Available before RF login.
    const qrBtn = await screen.findByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(await within(sheet).findByRole('alert')).toHaveTextContent('Contact missing from Companion flash');
    // Error stays inside the dialog — only one alert in the whole document (no page-level MeshCoreErrorBar).
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    expect(log.writes).toHaveLength(0);
  });

  it('opens the room server QR sheet from a logged-in MeshCoreRoom header and hides it when unauthenticated', async () => {
    const { unmount } = renderMeshCore(`${HELTEC}/room/${MC.athensRoom}`);
    const card = (await screen.findByRole('heading', { name: 'Log in to read posts' })).parentElement!;
    fireEvent.click(within(card).getByRole('button', { name: 'Login' }));
    await screen.findByRole('button', { name: 'Log out' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(await within(sheet).findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://04a3b7');
    expect(within(sheet).getByText('Athens Room')).toBeInTheDocument();
    unmount();

    renderMeshCore(`${HELTEC}/room/${MC.athensRoom}`, { fixtures: ANON_PUBLIC_AUTH });
    await screen.findByRole('heading', { level: 1, name: /Athens Room/ });
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });
});
