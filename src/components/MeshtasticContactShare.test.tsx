/**
 * @vitest-environment jsdom
 *
 * The contact QR packs the long name and public key where the public-instance
 * redactor cannot reach, so the server refuses it to a signed-out viewer while
 * either is hidden. The card is not offered then, and a refusal that comes
 * back anyway says why instead of a generic failure (#6365).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { AuthContext } from '../contexts/authContextObject';
import { ApiError } from '../services/api';

vi.mock('./common/QrCodeCanvas', () => ({ QrCodeCanvas: () => <div data-testid="qr" /> }));
vi.mock('../services/api', async (orig) => {
  const actual = await orig<typeof import('../services/api')>();
  actual.default.getMeshtasticContactUrl = vi.fn();
  return actual;
});

import apiService from '../services/api';
import { MeshtasticContactShare } from './MeshtasticContactShare';
import { contactShareRefused } from './meshtasticContactShareAccess';

type Cfg = { enabled: boolean; hideLongNames: boolean; hidePublicKeys: boolean };
const authValue = (authenticated: boolean, publicInstance?: Cfg) =>
  ({ authStatus: { authenticated, publicInstance: publicInstance && { ...publicInstance, roundTimestamps: false, hideMessageText: false } } }) as never;

const renderShare = (value: unknown) =>
  render(
    <AuthContext.Provider value={value as never}>
      <MeshtasticContactShare nodeNum={0x1234} sourceId="src-a" nodeName="Alice" />
    </AuthContext.Provider>,
  );

beforeEach(() => {
  vi.mocked(apiService.getMeshtasticContactUrl).mockReset();
});

describe('MeshtasticContactShare on a public instance', () => {
  it('is not offered to a signed-out viewer while long names or keys are hidden', () => {
    renderShare(authValue(false, { enabled: true, hideLongNames: true, hidePublicKeys: false }));
    expect(screen.queryByRole('button', { name: 'node_details.contact_share.show' })).toBeNull();
    renderShare(authValue(false, { enabled: true, hideLongNames: false, hidePublicKeys: true }));
    expect(screen.queryByRole('button', { name: 'node_details.contact_share.show' })).toBeNull();
  });

  it('is offered when nothing it carries is hidden, and to a signed-in viewer', () => {
    const { unmount } = renderShare(authValue(false, { enabled: true, hideLongNames: false, hidePublicKeys: false }));
    expect(screen.getByRole('button', { name: 'node_details.contact_share.show' })).toBeInTheDocument();
    unmount();
    renderShare(authValue(true, { enabled: true, hideLongNames: true, hidePublicKeys: true }));
    expect(screen.getByRole('button', { name: 'node_details.contact_share.show' })).toBeInTheDocument();
  });

  it('a public-instance refusal that comes back anyway says so', async () => {
    vi.mocked(apiService.getMeshtasticContactUrl).mockRejectedValue(
      new ApiError('Not available on this public instance.', 403, { code: 'PUBLIC_INSTANCE_UNSUPPORTED_RESPONSE' }),
    );
    renderShare(authValue(true));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'node_details.contact_share.show' })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('node_details.contact_share.public_unavailable');
  });

  it('any other failure keeps the generic message', async () => {
    vi.mocked(apiService.getMeshtasticContactUrl).mockRejectedValue(new ApiError('boom', 500));
    renderShare(authValue(true));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'node_details.contact_share.show' })); });
    expect(await screen.findByRole('alert')).toHaveTextContent('node_details.contact_share.error');
  });

  it('contactShareRefused matches the server rule', () => {
    const view = (active: boolean, hideLongNames: boolean, hidePublicKeys: boolean) =>
      ({ active, hideLongNames, hidePublicKeys, coarseTime: false, hideMessageText: false });
    expect(contactShareRefused(view(true, true, false))).toBe(true);
    expect(contactShareRefused(view(true, false, true))).toBe(true);
    expect(contactShareRefused(view(true, false, false))).toBe(false);
    expect(contactShareRefused(view(false, true, true))).toBe(false);
  });
});
