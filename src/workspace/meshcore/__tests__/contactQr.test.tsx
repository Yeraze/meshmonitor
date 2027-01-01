/**
 * @vitest-environment jsdom
 *
 * Workspace integration tests for MeshCore contact QR Code sheets and
 * Export/QR security gates (#6257):
 * - ContactPage (dedicated QR Code button & Data menu item alongside Export)
 * - MeshCoreInfoPage (self node QR + signed export, including Repeater telemetryRef.nodeId)
 * - MeshCoreRoom (room server QR before and after login)
 * - contact/add QR works for DB-only/offline/unauthenticated unredacted nodes,
 *   while signed export remains strictly gated to signed-in connected Companion
 *   and public-instance redaction hides QR codes
 */
import { afterEach, describe, it, expect, vi } from 'vitest';
import { fireEvent, screen, within } from '@testing-library/react';
import { MC, mcContacts, mcNodes, mcStatus } from '../../__fixtures__/meshcore';
import { syncRoomSessionsOwner } from '../roomSessions';
import { HELTEC, renderMeshCore } from './renderMeshCore';

afterEach(() => syncRoomSessionsOwner('test-reset'));

vi.mock('../../../contexts/WebSocketContext', async (orig) => (await import('./mocks')).wsMock(orig));
vi.mock('../../../components/common/QrCodeCanvas', () => ({
  QrCodeCanvas: ({ value }: { value: string }) => <canvas data-testid="qr-canvas" data-value={value} />,
}));

const makeAnonPublicAuth = (overrides?: { hideLongNames?: boolean; hidePublicKeys?: boolean }) => ({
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
    publicInstance: {
      enabled: true,
      hideLongNames: overrides?.hideLongNames ?? false,
      hidePublicKeys: overrides?.hidePublicKeys ?? false,
      roundTimestamps: false,
      hideMessageText: false,
    },
  }),
});

const ANON_PUBLIC_AUTH = makeAnonPublicAuth();
const ANON_PUBLIC_REDACTED = makeAnonPublicAuth({ hidePublicKeys: true });

describe('Workspace MeshCore contact QR sheets', () => {
  it('opens the Contact QR sheet from the dedicated QR Code button alongside Export and sends zero RF writes', async () => {
    const { log } = renderMeshCore(`${HELTEC}/node/${MC.nikos}`);
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });

    expect(screen.getByRole('button', { name: 'Export meshcore://' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Nikos%20T-Echo&public_key=${MC.nikos.toLowerCase()}&type=1`,
    );
    expect(await within(sheet).findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://04a3b7',
    );
    expect(log.writes).toHaveLength(0);
  });

  it('disables Export when contact.onDevice === false or node is DB-only (nodeRow only), while keeping QR Code enabled in local-only mode', async () => {
    const exportSpy = vi.fn(() => ({ success: true, data: { advertBytes: [4, 0xa3, 0xb7] } }));
    const { unmount } = renderMeshCore(`${HELTEC}/node/${MC.glyfada}`, {
      fixtures: { 'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy },
    });
    await screen.findByRole('heading', { level: 1, name: 'Glyfada Beach' });

    const exportBtn = screen.getByRole('button', { name: 'Export meshcore://' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(exportBtn).toBeDisabled();
    expect(exportBtn).toHaveAttribute(
      'title',
      "This node is not in the radio's contact list. Add it to the radio first.",
    );
    expect(qrBtn).toBeEnabled();

    fireEvent.click(qrBtn);
    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Glyfada%20Beach&public_key=${MC.glyfada.toLowerCase()}&type=1`,
    );
    expect(within(sheet).queryByText(/Signed advert URL/)).toBeNull();
    expect(exportSpy).not.toHaveBeenCalled();
    unmount();

    // Sensor only in mcNodes (never in mcContacts): also treated as not-on-device.
    renderMeshCore(`${HELTEC}/node/${MC.weather}`, {
      fixtures: { 'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy },
    });
    await screen.findByRole('heading', { level: 1, name: 'Kifisia Weather' });
    expect(screen.getByRole('button', { name: 'Export meshcore://' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));
    const weatherSheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(weatherSheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Kifisia%20Weather&public_key=${MC.weather.toLowerCase()}&type=4`,
    );
    expect(exportSpy).not.toHaveBeenCalled();
  });

  it('exports self via "/contacts/self/export" and strips " (local)" only for isLocal === true (#4438)', async () => {
    const exportKeys: string[] = [];
    const contactsWithLocalLabel = mcContacts.map((c) => {
      if (c.publicKey === MC.self) return { ...c, advName: 'Heltec MeshCore (local)', isLocal: true };
      if (c.publicKey === MC.nikos) return { ...c, advName: 'Imposter (local)', isLocal: false };
      return c;
    });
    const fixtures = {
      'GET /api/sources/:id/meshcore/snapshot': () => ({
        success: true,
        data: { status: mcStatus, contacts: contactsWithLocalLabel, nodes: mcNodes, messages: [], seqCursor: 0 },
      }),
      'GET /api/sources/:id/meshcore/contacts/:pk/export': (url: URL) => {
        const match = url.pathname.match(/\/contacts\/([^/]+)\/export$/);
        if (match) exportKeys.push(match[1]);
        return { success: true, data: { advertBytes: [0xca, 0xfe] } };
      },
    };

    const { unmount } = renderMeshCore(`${HELTEC}/node/${MC.self}`, { fixtures });
    await screen.findByRole('heading', { level: 1, name: 'Heltec MeshCore (local)' });

    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));
    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Heltec%20MeshCore&public_key=${MC.self.toLowerCase()}&type=1`,
    );
    expect(await within(sheet).findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://cafe',
    );
    expect(exportKeys).toEqual(['self']);
    unmount();

    // Negative control (#4438): stranger named "(local)" without isLocal keeps its full name and pubkey.
    exportKeys.length = 0;
    renderMeshCore(`${HELTEC}/node/${MC.nikos}`, { fixtures });
    await screen.findByRole('heading', { level: 1, name: 'Imposter (local)' });
    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));
    const strangerSheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(strangerSheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Imposter%20(local)&public_key=${MC.nikos.toLowerCase()}&type=1`,
    );
    expect(await within(strangerSheet).findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://cafe',
    );
    expect(exportKeys).toEqual([MC.nikos]);
  });

  it('opens the Contact QR sheet for a repeater from the Data menu', async () => {
    renderMeshCore(`${HELTEC}/node/${MC.lycabettus}`, { phone: true });
    await screen.findByRole('heading', { level: 1, name: 'Lycabettus Repeater' });

    fireEvent.click(screen.getByRole('button', { name: 'Data' }));
    const panel = await screen.findByRole('tabpanel');
    expect(within(panel).getByRole('button', { name: /Export meshcore:\/\// })).toBeEnabled();
    fireEvent.click(within(panel).getByRole('button', { name: /^QR Code/ }));

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Lycabettus%20Repeater&public_key=${MC.lycabettus.toLowerCase()}&type=2`,
    );
    expect(await within(sheet).findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://04a3b7',
    );
    expect(within(sheet).getByText('Repeater')).toBeInTheDocument();
  });

  it('disables Export for unauthenticated public-instance viewers, allows unredacted local QR, and disables QR when redacted', async () => {
    const exportSpy = vi.fn(() => ({ success: true, data: { advertBytes: [4, 0xa3, 0xb7] } }));
    const { unmount } = renderMeshCore(`${HELTEC}/node/${MC.nikos}`, {
      fixtures: { ...ANON_PUBLIC_AUTH, 'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy },
    });
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });

    const exportBtn = screen.getByRole('button', { name: 'Export meshcore://' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(exportBtn).toBeDisabled();
    expect(exportBtn).toHaveAttribute('title', 'Sign in to export contacts.');
    expect(screen.getByText('Sign in to export contacts.')).toBeInTheDocument();
    expect(qrBtn).toBeEnabled();

    fireEvent.click(qrBtn);
    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Nikos%20T-Echo&public_key=${MC.nikos.toLowerCase()}&type=1`,
    );
    expect(exportSpy).not.toHaveBeenCalled();
    unmount();

    renderMeshCore(`${HELTEC}/node/${MC.nikos}`, { fixtures: ANON_PUBLIC_REDACTED });
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });
    const redactedQrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(redactedQrBtn).toBeDisabled();
    expect(redactedQrBtn).toHaveAttribute(
      'title',
      'Contact QR codes are unavailable when public-instance redaction hides names or keys.',
    );
  });

  it('disables Export on ContactPage when disconnected while keeping local QR Code enabled', async () => {
    const offline = { ...mcStatus, connected: false };
    const exportSpy = vi.fn(() => ({ success: true, data: { advertBytes: [4, 0xa3, 0xb7] } }));
    renderMeshCore(`${HELTEC}/node/${MC.nikos}`, {
      fixtures: {
        'GET /api/sources/:id/meshcore/status': () => ({ success: true, data: offline }),
        'GET /api/sources/:id/meshcore/snapshot': () => ({
          success: true,
          data: { status: offline, contacts: mcContacts, nodes: [], messages: [], seqCursor: 0 },
        }),
        'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy,
      },
    });
    await screen.findByRole('heading', { level: 1, name: 'Nikos T-Echo' });

    expect(screen.getByRole('button', { name: 'Export meshcore://' })).toBeDisabled();
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(qrBtn).toBeEnabled();

    fireEvent.click(qrBtn);
    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Nikos%20T-Echo&public_key=${MC.nikos.toLowerCase()}&type=1`,
    );
    expect(exportSpy).not.toHaveBeenCalled();
  });

  it('shows self contact/add QR and signed advert from MeshCoreInfoPage', async () => {
    const { log } = renderMeshCore(`${HELTEC}/info`);
    const qrBtn = await screen.findByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Heltec%20MeshCore&public_key=${MC.self.toLowerCase()}&type=1`,
    );
    expect(await within(sheet).findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://04a3b7',
    );
    expect(within(sheet).getByText('Heltec MeshCore')).toBeInTheDocument();
    expect(log.writes).toHaveLength(0);
  });

  it('resolves Repeater self key from telemetryRef.nodeId on MeshCoreInfoPage when identity.publicKey is "repeater"', async () => {
    const exportSpy = vi.fn(() => ({ success: true, data: { advertBytes: [4, 0xa3, 0xb7] } }));
    const repeaterStatus = {
      ...mcStatus,
      deviceType: 2,
      deviceTypeName: 'Repeater',
      localNode: { ...mcStatus.localNode, publicKey: 'repeater', name: 'Lycabettus Repeater', advType: 2 },
    };
    renderMeshCore(`${HELTEC}/info`, {
      fixtures: {
        'GET /api/sources/:id/meshcore/status': () => ({ success: true, data: repeaterStatus }),
        'GET /api/sources/:id/meshcore/snapshot': () => ({
          success: true,
          data: { status: repeaterStatus, contacts: mcContacts, nodes: mcNodes, messages: [], seqCursor: 0 },
        }),
        'GET /api/sources/:id/meshcore/info': () => ({
          success: true,
          data: {
            sourceId: 'src-heltec',
            connected: true,
            deviceType: 2,
            deviceTypeName: 'Repeater',
            identity: { publicKey: 'repeater', name: 'Lycabettus Repeater', advType: 2, model: 'Heltec V3' },
            latest: null,
            telemetryRef: { nodeId: MC.lycabettus, sourceId: 'src-heltec' },
          },
        }),
        'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy,
      },
    });

    fireEvent.click(await screen.findByRole('button', { name: 'QR Code' }));
    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Lycabettus%20Repeater&public_key=${MC.lycabettus.toLowerCase()}&type=2`,
    );
    expect(exportSpy).not.toHaveBeenCalled();
  });

  it('keeps self QR local-only on MeshCoreInfoPage when disconnected/unauthenticated and hides it when redacted', async () => {
    const exportSpy = vi.fn(() => ({ success: true, data: { advertBytes: [4, 0xa3, 0xb7] } }));
    const { unmount } = renderMeshCore(`${HELTEC}/info`, {
      fixtures: { ...ANON_PUBLIC_AUTH, 'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy },
    });
    const qrBtn = await screen.findByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);
    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Heltec%20MeshCore&public_key=${MC.self.toLowerCase()}&type=1`,
    );
    expect(exportSpy).not.toHaveBeenCalled();
    unmount();

    const offline = { ...mcStatus, connected: false };
    const { unmount: u2 } = renderMeshCore(`${HELTEC}/info`, {
      fixtures: {
        'GET /api/sources/:id/meshcore/status': () => ({ success: true, data: offline }),
        'GET /api/sources/:id/meshcore/snapshot': () => ({
          success: true,
          data: { status: offline, contacts: mcContacts, nodes: [], messages: [], seqCursor: 0 },
        }),
        'GET /api/sources/:id/meshcore/contacts/:pk/export': exportSpy,
      },
    });
    fireEvent.click(await screen.findByRole('button', { name: 'QR Code' }));
    const offlineSheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(offlineSheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Heltec%20MeshCore&public_key=${MC.self.toLowerCase()}&type=1`,
    );
    expect(exportSpy).not.toHaveBeenCalled();
    u2();

    renderMeshCore(`${HELTEC}/info`, { fixtures: ANON_PUBLIC_REDACTED });
    await screen.findByText('Heltec V3');
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('opens the room server QR sheet before logging in (0 RF writes) and keeps signed-export fallback calm & inline without polluting MeshCoreErrorBar', async () => {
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
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Athens%20Room&public_key=${MC.athensRoom.toLowerCase()}&type=3`,
    );
    const fallback = await within(sheet).findByText(/No signed advert is stored on the radio/i);
    expect(fallback).toHaveAttribute('title', 'Contact missing from Companion flash');
    // No error alerts on the page (no page-level MeshCoreErrorBar pollution).
    expect(screen.queryAllByRole('alert')).toHaveLength(0);
    expect(log.writes).toHaveLength(0);
  });

  it('opens the room server QR sheet from a logged-in MeshCoreRoom header and hides it when public-instance redacts keys', async () => {
    const { unmount } = renderMeshCore(`${HELTEC}/room/${MC.athensRoom}`);
    const card = (await screen.findByRole('heading', { name: 'Log in to read posts' })).parentElement!;
    fireEvent.click(within(card).getByRole('button', { name: 'Login' }));
    await screen.findByRole('button', { name: 'Log out' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);

    const sheet = await screen.findByRole('dialog', { name: 'Contact QR code' });
    expect(within(sheet).getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Athens%20Room&public_key=${MC.athensRoom.toLowerCase()}&type=3`,
    );
    expect(await within(sheet).findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://04a3b7',
    );
    expect(within(sheet).getByText('Athens Room')).toBeInTheDocument();
    unmount();

    renderMeshCore(`${HELTEC}/room/${MC.athensRoom}`, { fixtures: ANON_PUBLIC_REDACTED });
    await screen.findByRole('heading', { level: 1, name: /Athens Room/ });
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });
});
