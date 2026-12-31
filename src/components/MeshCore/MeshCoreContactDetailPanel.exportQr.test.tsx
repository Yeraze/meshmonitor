/**
 * @vitest-environment jsdom
 *
 * Integration tests for the dedicated QR Code button alongside Export in
 * Classic MeshCoreContactDetailPanel (#6257).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { AuthContext, type AuthContextType } from '../../contexts/authContextObject';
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
});

describe('MeshCoreContactDetailPanel QR Code button', () => {
  it('renders both Export and QR Code buttons, opens QR modal on QR Code click, and closes it on contact switch', async () => {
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
    expect(await screen.findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://deadbeef');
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

  it('keeps an open QR modal mounted across a transient disconnect and does not reopen it on reconnect', async () => {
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
    expect(await screen.findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://deadbeef');
    expect(onExportContact).toHaveBeenCalledTimes(1);

    // Transient disconnect hides the trigger buttons but leaves the open modal intact.
    rerender(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        exportConnected={false}
        onExportContact={onExportContact}
      />,
    );
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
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
    expect(screen.getByRole('button', { name: 'QR Code' })).toBeInTheDocument();
    expect(onExportContact).toHaveBeenCalledTimes(1);
  });

  it('disables Export and QR Code with a tooltip when contact.onDevice === false', () => {
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Glyfada', advType: 1, onDevice: false }}
        publicKey={PK_A}
        isCompanion
        onExportContact={vi.fn()}
      />,
    );

    const exportBtn = screen.getByRole('button', { name: 'Export' });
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

  it('hides Export and QR Code for prefix-only keys', () => {
    render(
      <MeshCoreContactDetailPanel
        contact={null}
        publicKey="fe04e2baeb33"
        isCompanion
        onExportContact={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('hides both Export and QR Code buttons on non-Companion sources', () => {
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion={false}
        onExportContact={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('hides both Export and QR Code buttons for signed-out public-instance viewers', () => {
    publicViewState.active = true;
    render(
      <MeshCoreContactDetailPanel
        contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
        publicKey={PK_A}
        isCompanion
        onExportContact={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });

  it('hides both Export and QR Code buttons for signed-out non-public-instance viewers inside AuthContext', () => {
    const anonAuth = {
      authStatus: {
        authenticated: false,
        user: null,
        permissions: {},
        publicInstance: { enabled: false },
      },
    } as unknown as AuthContextType;

    render(
      <AuthContext.Provider value={anonAuth}>
        <MeshCoreContactDetailPanel
          contact={{ publicKey: PK_A, advName: 'Polaris-Room', advType: 3 }}
          publicKey={PK_A}
          isCompanion
          onExportContact={vi.fn()}
        />
      </AuthContext.Provider>,
    );

    expect(screen.queryByRole('button', { name: 'Export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'QR Code' })).toBeNull();
  });
});
