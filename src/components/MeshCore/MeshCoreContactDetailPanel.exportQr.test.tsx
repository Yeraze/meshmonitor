/**
 * @vitest-environment jsdom
 *
 * Integration tests for the dedicated QR Code button alongside Export in
 * Classic MeshCoreContactDetailPanel (#6257).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AuthContext } from '../../contexts/authContextObject';
import type { AuthContextType } from '../../contexts/AuthContext';
import { MeshCoreContactDetailPanel } from './MeshCoreContactDetailPanel';

const { publicViewState } = vi.hoisted(() => ({
  publicViewState: { active: false, hideLongNames: false, hidePublicKeys: false, coarseTime: false, hideMessageText: false },
}));

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

vi.mock('../../contexts/SettingsContext', () => ({
  useSettings: () => ({ timeFormat: '24', dateFormat: 'YYYY-MM-DD', telemetryVisualizationHours: 24 }),
}));

vi.mock('../../contexts/SourceContext', () => ({
  useSource: () => ({ sourceId: 'src-mc' }),
}));

vi.mock('../../hooks/usePublicInstanceView', () => ({
  usePublicInstanceView: () => publicViewState,
}));

vi.mock('../../hooks/useBatteryChemistry', () => ({
  useBatteryEstimate: () => () => null,
}));

vi.mock('../NodeNameHistory', () => ({ default: () => null }));
vi.mock('../DirectRfSection', () => ({ DirectRfSection: () => null }));
vi.mock('./MeshCoreTraceSnrCard', () => ({ MeshCoreTraceSnrCard: () => null }));
vi.mock('./MeshCoreTracePathMap', () => ({ MeshCoreTracePathMap: () => null }));
vi.mock('./MeshCoreTraceSnrCharts', () => ({ MeshCoreTraceSnrCharts: () => null }));
vi.mock('./MeshCoreNeighborSnrCharts', () => ({ MeshCoreNeighborSnrCharts: () => null }));
vi.mock('../common/QrCodeCanvas', () => ({
  QrCodeCanvas: ({ value }: { value: string }) => <canvas data-testid="qr-canvas" data-value={value} />,
}));

const PK_A = 'fe04e2baeb337d4dc66fced19aef8b53a7049436cd5e1903c17ffcb730d8a324';
const PK_B = '2f2559b2997670903e7ed91b45d96dc8a132aa3cae01ba80a5005fe0324f1faf';

beforeEach(() => {
  vi.clearAllMocks();
  publicViewState.active = false;
  publicViewState.hideLongNames = false;
  publicViewState.hidePublicKeys = false;
});

describe('MeshCoreContactDetailPanel QR Code button', () => {
  it('renders both Export and QR Code buttons, opens contact/add QR + signed URL modal, and closes on contact switch', async () => {
    const onExportContact = vi.fn().mockResolvedValue([0xde, 0xad, 0xbe, 0xef]);

    const { rerender } = render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        onExportContact={onExportContact}
      />,
    );

    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Polaris-Room&public_key=${PK_A}&type=3`,
    );
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://deadbeef',
    );
    expect(onExportContact).toHaveBeenCalledWith(PK_A, expect.objectContaining({ quiet: true }));

    rerender(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_B, advName: 'Mayfield Repeater', advType: 2 }}
        publicKey={PK_B}
        isCompanion
        onExportContact={onExportContact}
      />,
    );

    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('uses "self" for signed export and strips " (local)" for the local node, without stripping non-local strangers', async () => {
    const onExportContact = vi.fn().mockResolvedValue([0xca, 0xfe]);

    const { unmount } = render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Base (local)', advType: 0, isLocal: true, onDevice: false }}
        publicKey={PK_A}
        selfPublicKey={PK_A}
        isCompanion
        onExportContact={onExportContact}
      />,
    );

    const exportBtn = screen.getByRole('button', { name: 'Export' });
    expect(exportBtn).toBeEnabled();
    fireEvent.click(exportBtn);
    expect(onExportContact).toHaveBeenCalledWith('self');

    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Polaris-Base&public_key=${PK_A}&type=1`,
    );
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://cafe',
    );
    expect(onExportContact).toHaveBeenCalledWith('self', expect.objectContaining({ quiet: true }));
    unmount();

    // Negative control (#4438): stranger named "(local)" without isLocal keeps its full name and pubkey.
    const onExportStranger = vi.fn().mockResolvedValue([0xbe, 0xef]);
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_B, advName: 'Imposter (local)', advType: 1, isLocal: false }}
        publicKey={PK_B}
        selfPublicKey={PK_A}
        isCompanion
        onExportContact={onExportStranger}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Imposter%20(local)&public_key=${PK_B}&type=1`,
    );
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://beef',
    );
    expect(onExportStranger).toHaveBeenCalledWith(PK_B, expect.objectContaining({ quiet: true }));
  });

  it('keeps QR Code available and an open modal mounted across a transient disconnect, and does not reopen on reconnect', async () => {
    const onExportContact = vi.fn().mockResolvedValue([0xde, 0xad, 0xbe, 0xef]);

    const { rerender } = render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        exportConnected
        onExportContact={onExportContact}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'QR Code' }));
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://deadbeef',
    );
    expect(onExportContact).toHaveBeenCalledTimes(1);

    // Transient disconnect hides Export while keeping QR Code button, open modal, and fetched signed URL intact.
    rerender(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        exportConnected={false}
        onExportContact={onExportContact}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.getByRole('button', { name: 'QR Code' })).toBeEnabled();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Polaris-Room&public_key=${PK_A}&type=3`,
    );
    expect(screen.getByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(
      'meshcore://deadbeef',
    );
    expect(onExportContact).toHaveBeenCalledTimes(1);

    // Closing while disconnected and reconnecting must NOT pop the modal back open.
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByRole('dialog')).toBeNull();

    rerender(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        exportConnected
        onExportContact={onExportContact}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'QR Code' })).toBeInTheDocument();
    expect(onExportContact).toHaveBeenCalledTimes(1);
  });

  it('disables Export with a tooltip when contact.onDevice === false, while keeping QR Code enabled in local-only mode', () => {
    const onExportContact = vi.fn();
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Glyfada', advType: 1, onDevice: false }}
        publicKey={PK_A}
        isCompanion
        onExportContact={onExportContact}
      />,
    );

    const exportBtn = screen.getByRole('button', { name: 'Export' });
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(exportBtn).toBeDisabled();
    expect(exportBtn).toHaveAttribute(
      'title',
      "This node is not in the radio's contact list. Add it to the radio first.",
    );
    expect(qrBtn).toBeEnabled();

    fireEvent.click(qrBtn);
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Glyfada&public_key=${PK_A}&type=1`,
    );
    expect(screen.queryByText(/Signed advert URL/)).toBeNull();
    expect(onExportContact).not.toHaveBeenCalled();
  });

  it('hides Export and QR Code for prefix-only keys or unknown contact types', () => {
    const { unmount } = render(
      <MeshCoreContactDetailPanel
        contact={null}
        publicKey="fe04e2baeb33"
        isCompanion
        onExportContact={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    unmount();

    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Unknown Role', advType: 0 }}
        publicKey={PK_A}
        isCompanion
        onExportContact={vi.fn()}
      />,
    );
    expect(screen.getByRole('button', { name: 'Export' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('hides Export on non-Companion sources while keeping local QR Code available', () => {
    const onExportContact = vi.fn();
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion={false}
        onExportContact={onExportContact}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    expect(qrBtn).toBeEnabled();
    fireEvent.click(qrBtn);
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Polaris-Room&public_key=${PK_A}&type=3`,
    );
    expect(onExportContact).not.toHaveBeenCalled();
  });

  it('hides QR Code when canReadNodes is false or public-instance redaction hides names/keys', () => {
    const { unmount } = render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        canReadNodes={false}
        onExportContact={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    unmount();

    publicViewState.active = true;
    publicViewState.hidePublicKeys = true;
    const { unmount: u2 } = render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        onExportContact={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    u2();

    publicViewState.hidePublicKeys = false;
    publicViewState.hideLongNames = true;
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        onExportContact={vi.fn()}
      />,
    );
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('hides Export for signed-out viewers while allowing unredacted local QR Code when nodes:read is granted', () => {
    const anonAuth = {
      authStatus: {
        authenticated: false,
        user: null,
        permissions: {},
        publicInstance: { enabled: false },
      },
    } as unknown as AuthContextType;
    const onExportContact = vi.fn();

    render(
      <AuthContext.Provider value={anonAuth}>
        <MeshCoreContactDetailPanel
          contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
          publicKey={PK_A}
          isCompanion
          onExportContact={onExportContact}
        />
      </AuthContext.Provider>,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    const qrBtn = screen.getByRole('button', { name: 'QR Code' });
    fireEvent.click(qrBtn);
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Polaris-Room&public_key=${PK_A}&type=3`,
    );
    expect(onExportContact).not.toHaveBeenCalled();
  });
});
