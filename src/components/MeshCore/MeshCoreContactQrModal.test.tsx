/**
 * @vitest-environment jsdom
 */
import { useEffect } from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import {
  MeshCoreContactQrBody,
  MeshCoreContactQrModal,
} from './MeshCoreContactQrModal';
import {
  formatMeshCoreContactUrl,
  isValidMeshCoreExportKey,
  meshcoreContactQrFilename,
  canExportMeshCoreContact,
  type ExportContactOptions,
} from './meshcoreContactQr';

const { copyMock, qrMockState } = vi.hoisted(() => ({
  copyMock: vi.fn(),
  qrMockState: { shouldFail: false },
}));

vi.mock('react-i18next', async () => {
  const { createReactI18nextMock } = await import('../../test/mockI18n');
  return createReactI18nextMock();
});

vi.mock('../../utils/clipboard', () => ({
  copyTextToClipboard: copyMock,
}));

vi.mock('../common/QrCodeCanvas', () => ({
  QrCodeCanvas: ({
    value,
    ariaLabel,
    onError,
  }: {
    value: string;
    ariaLabel?: string;
    onError?: (err: unknown) => void;
  }) => {
    useEffect(() => {
      if (qrMockState.shouldFail) {
        onError?.(new Error('QR encode failed'));
      }
    }, [value, onError]);
    return <canvas data-testid="qr-canvas" data-value={value} role="img" aria-label={ariaLabel} />;
  },
}));

const SAMPLE_PK = 'fe04e2baeb337d4dc66fced19aef8b53a7049436cd5e1903c17ffcb730d8a324';
const SAMPLE_PK_2 = '2f2559b2997670903e7ed91b45d96dc8a132aa3cae01ba80a5005fe0324f1faf';
const SAMPLE_BYTES = [0x04, 0xa3, 0xb7, 0x00, 0xff];
const SAMPLE_URL = 'meshcore://04a3b700ff';

beforeEach(() => {
  vi.clearAllMocks();
  copyMock.mockResolvedValue(true);
  qrMockState.shouldFail = false;
});

describe('formatMeshCoreContactUrl', () => {
  it('encodes advert bytes as lowercase zero-padded hex with meshcore:// prefix', () => {
    expect(formatMeshCoreContactUrl(SAMPLE_BYTES)).toBe(SAMPLE_URL);
  });

  it('masks out-of-range numbers to single bytes so only hex appears in the URL', () => {
    expect(formatMeshCoreContactUrl([0x1ab, -1])).toBe('meshcore://abff');
  });
});

describe('isValidMeshCoreExportKey & canExportMeshCoreContact', () => {
  it('accepts "self" and 64-char hex keys, rejecting prefixes and malformed keys', () => {
    expect(isValidMeshCoreExportKey('self')).toBe(true);
    expect(isValidMeshCoreExportKey(SAMPLE_PK)).toBe(true);
    expect(isValidMeshCoreExportKey(SAMPLE_PK.toUpperCase())).toBe(true);
    expect(isValidMeshCoreExportKey('fe04e2baeb33')).toBe(false);
    expect(isValidMeshCoreExportKey('')).toBe(false);
    expect(isValidMeshCoreExportKey('g'.repeat(64))).toBe(false);
  });

  it('requires authentication, nodes:read, Companion, connection, onDevice, and valid key', () => {
    const base = {
      authenticated: true,
      canReadNodes: true,
      isCompanion: true,
      connected: true,
      onDevice: true,
      exportKey: SAMPLE_PK,
    };
    expect(canExportMeshCoreContact(base)).toBe(true);
    expect(canExportMeshCoreContact({ ...base, authenticated: false })).toBe(false);
    expect(canExportMeshCoreContact({ ...base, canReadNodes: false })).toBe(false);
    expect(canExportMeshCoreContact({ ...base, isCompanion: false })).toBe(false);
    expect(canExportMeshCoreContact({ ...base, connected: false })).toBe(false);
    expect(canExportMeshCoreContact({ ...base, onDevice: false })).toBe(false);
    expect(canExportMeshCoreContact({ ...base, exportKey: 'fe04e2baeb33' })).toBe(false);
  });
});

describe('meshcoreContactQrFilename', () => {
  it('sanitizes contact names into a safe lowercase PNG filename', () => {
    expect(meshcoreContactQrFilename('Polaris-Room (Bay Area!)', SAMPLE_PK)).toBe(
      'polaris-room-bay-area-meshcore-qr.png',
    );
  });

  it('falls back to the public key prefix when the name has no ASCII alphanumerics', () => {
    expect(meshcoreContactQrFilename('📡', SAMPLE_PK)).toBe('fe04e2ba-meshcore-qr.png');
  });

  it('falls back to contact when both name and public key are unavailable', () => {
    expect(meshcoreContactQrFilename('   ', null)).toBe('contact-meshcore-qr.png');
  });
});

describe('MeshCoreContactQrBody', () => {
  it('exports quietly, renders the QR canvas and read-only URL, and shows role metadata', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
        onExport={onExport}
      />,
    );

    expect(screen.getByRole('status')).toHaveTextContent('Exporting signed contact from radio…');
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(SAMPLE_PK, expect.objectContaining({ quiet: true })),
    );

    const canvas = await screen.findByTestId('qr-canvas');
    expect(canvas).toHaveAttribute('data-value', SAMPLE_URL);

    const input = screen.getByRole('textbox', { name: 'MeshCore contact URL' });
    expect(input).toHaveValue(SAMPLE_URL);
    expect(input).toHaveAttribute('readonly');
    expect(screen.getByText('Polaris-Room')).toBeInTheDocument();
    expect(screen.getByText('Room Server')).toBeInTheDocument();
    expect(screen.getByText('fe04e2ba…30d8a324')).toHaveAttribute('title', SAMPLE_PK);
  });

  it('exports self using "self" while displaying the local node public key', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Base"
        exportKey="self"
        displayPublicKey={SAMPLE_PK}
        advType={1}
        onExport={onExport}
      />,
    );

    await screen.findByTestId('qr-canvas');
    expect(onExport).toHaveBeenCalledWith('self', expect.objectContaining({ quiet: true }));
    expect(screen.getByText('fe04e2ba…30d8a324')).toHaveAttribute('title', SAMPLE_PK);
  });

  it('copies the meshcore:// URL, announces via aria-live, and resets after 2200ms', async () => {
    vi.useFakeTimers();
    try {
      const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
      const { unmount } = render(
        <MeshCoreContactQrBody
          contactName="Polaris-Room"
          exportKey={SAMPLE_PK}
          onExport={onExport}
        />,
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      const copyBtn = screen.getByRole('button', { name: 'Copy URL' });
      await act(async () => {
        fireEvent.click(copyBtn);
        await Promise.resolve();
      });

      expect(copyMock).toHaveBeenCalledWith(SAMPLE_URL);
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
      expect(screen.getByRole('status')).toHaveTextContent('Copied');

      act(() => {
        vi.advanceTimersByTime(2200);
      });
      expect(screen.getByRole('button', { name: 'Copy URL' })).toBeInTheDocument();
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows an inline error instead of window.prompt when clipboard copy fails', async () => {
    copyMock.mockResolvedValue(false);
    const promptSpy = vi.spyOn(window, 'prompt').mockImplementation(() => null);
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        onExport={onExport}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Copy URL' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not copy automatically. Select the URL above to copy it manually.',
    );
    expect(promptSpy).not.toHaveBeenCalled();
    promptSpy.mockRestore();
  });

  it('downloads the rendered QR canvas as a PNG with a sanitized filename', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    const toDataURLSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValue('data:image/png;base64,AAAA');
    const clickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    let createdLink: HTMLAnchorElement | null = null;
    const origCreateElement = document.createElement.bind(document);
    const createSpy = vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const el = origCreateElement(tagName);
      if (tagName.toLowerCase() === 'a') createdLink = el as HTMLAnchorElement;
      return el;
    }) as typeof document.createElement);

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        onExport={onExport}
      />,
    );

    fireEvent.click(await screen.findByRole('button', { name: 'Download PNG' }));

    expect(toDataURLSpy).toHaveBeenCalledWith('image/png');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(createdLink).not.toBeNull();
    expect(createdLink!.download).toBe('polaris-room-meshcore-qr.png');
    expect(createdLink!.href).toBe('data:image/png;base64,AAAA');

    createSpy.mockRestore();
    clickSpy.mockRestore();
    toDataURLSpy.mockRestore();
  });

  it('shows an error alert when toDataURL returns an unexpected non-PNG data URL or throws', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    const toDataURLSpy = vi
      .spyOn(HTMLCanvasElement.prototype, 'toDataURL')
      .mockReturnValueOnce('data:text/plain;base64,AAAA')
      .mockImplementationOnce(() => {
        throw new Error('tainted canvas');
      });

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        onExport={onExport}
      />,
    );

    const downloadBtn = await screen.findByRole('button', { name: 'Download PNG' });
    fireEvent.click(downloadBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not download QR image.');

    fireEvent.click(downloadBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not download QR image.');
    toDataURLSpy.mockRestore();
  });

  it('hides the canvas, disables Download PNG, and keeps Copy URL working when QrCodeCanvas errors', async () => {
    qrMockState.shouldFail = true;
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    const toDataURLSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        onExport={onExport}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to render QR code.');
    expect(screen.queryByTestId('qr-canvas')).toBeNull();
    const downloadBtn = screen.getByRole('button', { name: 'Download PNG' });
    expect(downloadBtn).toBeDisabled();
    fireEvent.click(downloadBtn);
    expect(toDataURLSpy).not.toHaveBeenCalled();

    // Copying the meshcore:// URL still works and does not wipe the QR render alert.
    fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(copyMock).toHaveBeenCalledWith(SAMPLE_URL));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to render QR code.');
    toDataURLSpy.mockRestore();
  });

  it('surfaces the server error from opts.onError inline and recovers cleanly on Retry', async () => {
    const onExport = vi.fn(async (_key: string, opts?: ExportContactOptions) => {
      if (onExport.mock.calls.length === 1) {
        opts?.onError?.('Radio does not hold this contact');
        return null;
      }
      return SAMPLE_BYTES;
    });

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        onExport={onExport}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Radio does not hold this contact');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByTestId('qr-canvas')).toHaveAttribute('data-value', SAMPLE_URL);
    expect(onExport).toHaveBeenCalledTimes(2);
  });

  it('treats empty advert bytes, rejected promises, and synchronous throws as export failures', async () => {
    const onExport = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('network'))
      .mockImplementationOnce(() => {
        throw new Error('sync boom');
      });

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        onExport={onExport}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not export this contact. Make sure the Companion radio is connected and holds this contact.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not export this contact. Make sure the Companion radio is connected and holds this contact.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(3));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not export this contact. Make sure the Companion radio is connected and holds this contact.',
    );
  });

  it('ignores stale responses when exportKey changes mid-flight', async () => {
    let resolveFirst!: (bytes: number[] | null) => void;
    let resolveSecond!: (bytes: number[] | null) => void;
    const onExport = vi
      .fn()
      .mockImplementationOnce(() => new Promise<number[] | null>((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise<number[] | null>((r) => { resolveSecond = r; }));

    const { rerender } = render(
      <MeshCoreContactQrBody contactName="Room A" exportKey={SAMPLE_PK} onExport={onExport} />,
    );
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(1));

    rerender(
      <MeshCoreContactQrBody contactName="Node B" exportKey={SAMPLE_PK_2} onExport={onExport} />,
    );
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveSecond([0xca, 0xfe]);
      await Promise.resolve();
    });
    expect(await screen.findByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://cafe');

    // Late resolution for Room A must not overwrite Node B's QR code.
    await act(async () => {
      resolveFirst([0xde, 0xad]);
      await Promise.resolve();
    });
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', 'meshcore://cafe');
  });
});

describe('MeshCoreContactQrModal', () => {
  it('does not export while closed and exports once opened', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    const onClose = vi.fn();

    const { rerender } = render(
      <MeshCoreContactQrModal
        isOpen={false}
        onClose={onClose}
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
        onExport={onExport}
      />,
    );

    expect(onExport).not.toHaveBeenCalled();

    rerender(
      <MeshCoreContactQrModal
        isOpen
        onClose={onClose}
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
        onExport={onExport}
      />,
    );

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
    expect(await screen.findByTestId('qr-canvas')).toHaveAttribute('data-value', SAMPLE_URL);
    expect(onExport).toHaveBeenCalledTimes(1);
  });
});
