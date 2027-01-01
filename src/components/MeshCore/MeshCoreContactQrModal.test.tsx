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
  canExportMeshCoreContact,
  canShowMeshCoreContactQr,
  formatMeshCoreContactAddUrl,
  formatMeshCoreContactUrl,
  isValidMeshCoreContactType,
  isValidMeshCoreExportKey,
  isValidMeshCorePublicKey,
  meshcoreContactQrFilename,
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
const SAMPLE_SIGNED_URL = 'meshcore://04a3b700ff';
const SAMPLE_ROOM_QR_URL = `meshcore://contact/add?name=Polaris-Room&public_key=${SAMPLE_PK}&type=3`;

beforeEach(() => {
  vi.clearAllMocks();
  copyMock.mockResolvedValue(true);
  qrMockState.shouldFail = false;
});

describe('formatMeshCoreContactUrl', () => {
  it('encodes advert bytes as lowercase zero-padded hex with meshcore:// prefix', () => {
    expect(formatMeshCoreContactUrl(SAMPLE_BYTES)).toBe(SAMPLE_SIGNED_URL);
  });

  it('masks out-of-range numbers to single bytes so only hex appears in the URL', () => {
    expect(formatMeshCoreContactUrl([0x1ab, -1])).toBe('meshcore://abff');
  });
});

describe('formatMeshCoreContactAddUrl', () => {
  it('builds the official MeshCore mobile app contact/add QR URL with lowercase public_key and RFC 3986 %20 spaces', () => {
    expect(
      formatMeshCoreContactAddUrl({
        name: 'Example Contact',
        publicKey: SAMPLE_PK.toUpperCase(),
        advType: 1,
      }),
    ).toBe(`meshcore://contact/add?name=Example%20Contact&public_key=${SAMPLE_PK}&type=1`);
  });

  it('URL-encodes special characters, Unicode/emoji, and falls back to the 8-char key prefix when name is blank', () => {
    expect(
      formatMeshCoreContactAddUrl({
        name: 'Hill & Bay / #1',
        publicKey: SAMPLE_PK,
        advType: 2,
      }),
    ).toBe(`meshcore://contact/add?name=Hill%20%26%20Bay%20%2F%20%231&public_key=${SAMPLE_PK}&type=2`);

    expect(
      formatMeshCoreContactAddUrl({
        name: 'Café 📡',
        publicKey: SAMPLE_PK,
        advType: 3,
      }),
    ).toBe(`meshcore://contact/add?name=Caf%C3%A9%20%F0%9F%93%A1&public_key=${SAMPLE_PK}&type=3`);

    expect(
      formatMeshCoreContactAddUrl({
        name: '   ',
        publicKey: SAMPLE_PK,
        advType: 4,
      }),
    ).toBe(`meshcore://contact/add?name=fe04e2ba&public_key=${SAMPLE_PK}&type=4`);
  });

  it('returns null for invalid keys or unknown/out-of-range advType', () => {
    expect(formatMeshCoreContactAddUrl({ name: 'Test', publicKey: 'fe04e2baeb33', advType: 1 })).toBeNull();
    expect(formatMeshCoreContactAddUrl({ name: 'Test', publicKey: null, advType: 1 })).toBeNull();
    expect(formatMeshCoreContactAddUrl({ name: 'Test', publicKey: SAMPLE_PK, advType: 0 })).toBeNull();
    expect(formatMeshCoreContactAddUrl({ name: 'Test', publicKey: SAMPLE_PK, advType: 5 })).toBeNull();
    expect(formatMeshCoreContactAddUrl({ name: 'Test', publicKey: SAMPLE_PK, advType: undefined })).toBeNull();
  });
});

describe('contact QR & export predicates', () => {
  it('validates 64-char hex keys, contact types 1..4, and export keys', () => {
    expect(isValidMeshCorePublicKey(SAMPLE_PK)).toBe(true);
    expect(isValidMeshCorePublicKey(SAMPLE_PK.toUpperCase())).toBe(true);
    expect(isValidMeshCorePublicKey('self')).toBe(false);
    expect(isValidMeshCorePublicKey('fe04e2baeb33')).toBe(false);
    expect(isValidMeshCorePublicKey('g'.repeat(64))).toBe(false);

    expect(isValidMeshCoreContactType(1)).toBe(true);
    expect(isValidMeshCoreContactType(2)).toBe(true);
    expect(isValidMeshCoreContactType(3)).toBe(true);
    expect(isValidMeshCoreContactType(4)).toBe(true);
    expect(isValidMeshCoreContactType(0)).toBe(false);
    expect(isValidMeshCoreContactType(5)).toBe(false);
    expect(isValidMeshCoreContactType(undefined)).toBe(false);

    expect(isValidMeshCoreExportKey('self')).toBe(true);
    expect(isValidMeshCoreExportKey(SAMPLE_PK)).toBe(true);
    expect(isValidMeshCoreExportKey('fe04e2baeb33')).toBe(false);
    expect(isValidMeshCoreExportKey('')).toBe(false);
  });

  it('canShowMeshCoreContactQr gates on valid key+type, nodes:read, and public-instance redaction', () => {
    const base = { publicKey: SAMPLE_PK, advType: 3, canReadNodes: true, hidePublicKeys: false, hideLongNames: false };
    expect(canShowMeshCoreContactQr(base)).toBe(true);
    expect(canShowMeshCoreContactQr({ publicKey: SAMPLE_PK, advType: 1 })).toBe(true);
    expect(canShowMeshCoreContactQr({ ...base, canReadNodes: false })).toBe(false);
    expect(canShowMeshCoreContactQr({ ...base, hidePublicKeys: true })).toBe(false);
    expect(canShowMeshCoreContactQr({ ...base, hideLongNames: true })).toBe(false);
    expect(canShowMeshCoreContactQr({ ...base, publicKey: 'fe04e2baeb33' })).toBe(false);
    expect(canShowMeshCoreContactQr({ ...base, advType: 0 })).toBe(false);
    expect(canShowMeshCoreContactQr({ ...base, advType: undefined })).toBe(false);
  });

  it('canExportMeshCoreContact requires authentication, nodes:read, Companion, connection, onDevice, and valid key', () => {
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
  it('renders the contact/add QR immediately and fetches the signed advert URL into the MeshMonitor import section', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
        onExport={onExport}
      />,
    );

    // QR canvas and contact/add URL are rendered immediately before export finishes.
    const canvas = screen.getByTestId('qr-canvas');
    expect(canvas).toHaveAttribute('data-value', SAMPLE_ROOM_QR_URL);
    const qrInput = screen.getByRole('textbox', { name: 'MeshCore app contact URL' });
    expect(qrInput).toHaveValue(SAMPLE_ROOM_QR_URL);
    expect(qrInput).toHaveAttribute('readonly');

    expect(screen.getByText('Exporting signed contact from radio…')).toBeInTheDocument();
    await waitFor(() =>
      expect(onExport).toHaveBeenCalledWith(SAMPLE_PK, expect.objectContaining({ quiet: true })),
    );

    const signedInput = await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' });
    expect(signedInput).toHaveValue(SAMPLE_SIGNED_URL);
    expect(signedInput).toHaveAttribute('readonly');
    expect(screen.getByText('Polaris-Room')).toBeInTheDocument();
    expect(screen.getByText('Room Server')).toBeInTheDocument();
    expect(screen.getByText('fe04e2ba…30d8a324')).toHaveAttribute('title', SAMPLE_PK);
  });

  it('renders cleanly in local-only mode when onExport is omitted (DB-only / offline / Repeater)', () => {
    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
      />,
    );

    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', SAMPLE_ROOM_QR_URL);
    expect(screen.getByRole('button', { name: 'Copy QR URL' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'Download PNG' })).toBeEnabled();
    expect(screen.queryByText(/Signed advert URL/)).toBeNull();
    expect(screen.getByText(/Generated locally from known contact info/)).toBeInTheDocument();
  });

  it('encodes displayPublicKey in the QR while exporting self using "self"', async () => {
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

    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Polaris-Base&public_key=${SAMPLE_PK}&type=1`,
    );
    await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' });
    expect(onExport).toHaveBeenCalledWith('self', expect.objectContaining({ quiet: true }));
    expect(screen.getByText('fe04e2ba…30d8a324')).toHaveAttribute('title', SAMPLE_PK);
  });

  it('copies the contact/add QR URL and signed URL independently, announces via aria-live, and resets after 2200ms', async () => {
    vi.useFakeTimers();
    try {
      const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
      const { unmount } = render(
        <MeshCoreContactQrBody
          contactName="Polaris-Room"
          exportKey={SAMPLE_PK}
          advType={3}
          onExport={onExport}
        />,
      );

      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy QR URL' }));
        await Promise.resolve();
      });

      expect(copyMock).toHaveBeenCalledWith(SAMPLE_ROOM_QR_URL);
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Copy URL' })).toBeInTheDocument();

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Copy URL' }));
        await Promise.resolve();
      });

      expect(copyMock).toHaveBeenCalledWith(SAMPLE_SIGNED_URL);
      expect(screen.getByRole('button', { name: 'Copy QR URL' })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument();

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

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Copy QR URL' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not copy automatically. Select the URL above to copy it manually.',
    );
    expect(promptSpy).not.toHaveBeenCalled();
    promptSpy.mockRestore();
  });

  it('downloads the rendered QR canvas as a PNG with a sanitized filename even without onExport', () => {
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
        advType={3}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Download PNG' }));

    expect(toDataURLSpy).toHaveBeenCalledWith('image/png');
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(createdLink).not.toBeNull();
    expect(createdLink!.download).toBe('polaris-room-meshcore-qr.png');
    expect(createdLink!.href).toBe('data:image/png;base64,AAAA');

    createSpy.mockRestore();
    clickSpy.mockRestore();
    toDataURLSpy.mockRestore();
  });

  it('shows an error alert when toDataURL returns an unexpected non-PNG data URL or throws', () => {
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
        advType={3}
      />,
    );

    const downloadBtn = screen.getByRole('button', { name: 'Download PNG' });
    fireEvent.click(downloadBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not download QR image.');

    fireEvent.click(downloadBtn);
    expect(screen.getByRole('alert')).toHaveTextContent('Could not download QR image.');
    toDataURLSpy.mockRestore();
  });

  it('hides the canvas, disables Download PNG, and keeps Copy buttons working when QrCodeCanvas errors', async () => {
    qrMockState.shouldFail = true;
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    const toDataURLSpy = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL');

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
        onExport={onExport}
      />,
    );

    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to render QR code.');
    expect(screen.queryByTestId('qr-canvas')).toBeNull();
    const downloadBtn = screen.getByRole('button', { name: 'Download PNG' });
    expect(downloadBtn).toBeDisabled();
    fireEvent.click(downloadBtn);
    expect(toDataURLSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Copy QR URL' }));
    await waitFor(() => expect(copyMock).toHaveBeenCalledWith(SAMPLE_ROOM_QR_URL));

    fireEvent.click(await screen.findByRole('button', { name: 'Copy URL' }));
    await waitFor(() => expect(copyMock).toHaveBeenCalledWith(SAMPLE_SIGNED_URL));
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to render QR code.');
    toDataURLSpy.mockRestore();
  });

  it('keeps the QR code usable when signed export fails and recovers cleanly on Retry', async () => {
    const onExport = vi.fn(async (_key: string, opts?: ExportContactOptions) => {
      if (onExport.mock.calls.length === 1) {
        opts?.onError?.('Radio does not hold an advert blob for this contact');
        return null;
      }
      return SAMPLE_BYTES;
    });

    render(
      <MeshCoreContactQrBody
        contactName="Polaris-Room"
        exportKey={SAMPLE_PK}
        advType={3}
        onExport={onExport}
      />,
    );

    // QR remains visible and no red alert is shown for missing signed advert.
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', SAMPLE_ROOM_QR_URL);
    const fallback = await screen.findByText(/No signed advert is stored on the radio/i);
    expect(fallback).toHaveAttribute('title', 'Radio does not hold an advert blob for this contact');
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    const signedInput = await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' });
    expect(signedInput).toHaveValue(SAMPLE_SIGNED_URL);
    expect(onExport).toHaveBeenCalledTimes(2);
  });

  it('treats empty advert bytes, rejected promises, and synchronous throws as signed-advert fallback without hiding the QR', async () => {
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
        advType={3}
        onExport={onExport}
      />,
    );

    expect(await screen.findByText(/No signed advert is stored on the radio/i)).toBeInTheDocument();
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', SAMPLE_ROOM_QR_URL);

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(2));
    expect(await screen.findByText(/No signed advert is stored on the radio/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(3));
    expect(await screen.findByText(/No signed advert is stored on the radio/i)).toBeInTheDocument();
  });

  it('ignores stale signed-export responses when exportKey changes mid-flight while updating the QR immediately', async () => {
    let resolveFirst!: (bytes: number[] | null) => void;
    let resolveSecond!: (bytes: number[] | null) => void;
    const onExport = vi
      .fn()
      .mockImplementationOnce(() => new Promise<number[] | null>((r) => { resolveFirst = r; }))
      .mockImplementationOnce(() => new Promise<number[] | null>((r) => { resolveSecond = r; }));

    const { rerender } = render(
      <MeshCoreContactQrBody contactName="Room A" exportKey={SAMPLE_PK} advType={3} onExport={onExport} />,
    );
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Room%20A&public_key=${SAMPLE_PK}&type=3`,
    );
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(1));

    rerender(
      <MeshCoreContactQrBody contactName="Node B" exportKey={SAMPLE_PK_2} advType={2} onExport={onExport} />,
    );
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute(
      'data-value',
      `meshcore://contact/add?name=Node%20B&public_key=${SAMPLE_PK_2}&type=2`,
    );
    await waitFor(() => expect(onExport).toHaveBeenCalledTimes(2));

    await act(async () => {
      resolveSecond([0xca, 0xfe]);
      await Promise.resolve();
    });
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue('meshcore://cafe');

    // Late resolution for Room A must not overwrite Node B's signed URL.
    await act(async () => {
      resolveFirst([0xde, 0xad]);
      await Promise.resolve();
    });
    expect(screen.getByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue('meshcore://cafe');
  });

  it('preserves an already-fetched signed URL across transient onExport removal/reconnection without re-fetching', async () => {
    const onExport = vi.fn().mockResolvedValue(SAMPLE_BYTES);
    const { rerender } = render(
      <MeshCoreContactQrBody contactName="Polaris-Room" exportKey={SAMPLE_PK} advType={3} onExport={onExport} />,
    );

    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(SAMPLE_SIGNED_URL);
    expect(onExport).toHaveBeenCalledTimes(1);

    rerender(
      <MeshCoreContactQrBody contactName="Polaris-Room" exportKey={SAMPLE_PK} advType={3} onExport={undefined} />,
    );
    expect(screen.getByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(SAMPLE_SIGNED_URL);

    rerender(
      <MeshCoreContactQrBody contactName="Polaris-Room" exportKey={SAMPLE_PK} advType={3} onExport={onExport} />,
    );
    expect(screen.getByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(SAMPLE_SIGNED_URL);
    expect(onExport).toHaveBeenCalledTimes(1);
  });

  it('shows an unavailable message when publicKey or advType cannot produce a contact/add URL', () => {
    render(
      <MeshCoreContactQrBody
        contactName="Unknown"
        exportKey="fe04e2baeb33"
        advType={0}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Needs a full public key and known contact type to build a QR code.',
    );
    expect(screen.queryByTestId('qr-canvas')).toBeNull();
  });
});

describe('MeshCoreContactQrModal', () => {
  it('does not export while closed and renders contact/add QR plus signed URL once opened', async () => {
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
    expect(screen.getByTestId('qr-canvas')).toHaveAttribute('data-value', SAMPLE_ROOM_QR_URL);
    expect(await screen.findByRole('textbox', { name: 'MeshCore signed contact URL' })).toHaveValue(SAMPLE_SIGNED_URL);
    expect(onExport).toHaveBeenCalledTimes(1);
  });
});
